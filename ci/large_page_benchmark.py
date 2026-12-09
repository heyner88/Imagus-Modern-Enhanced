"""Large-page mixed-media benchmark with static and dynamically appended gallery fixtures."""
import copy
import functools
import json
import pathlib
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

out = pathlib.Path(sys.argv[2])
adaptive = len(sys.argv) > 3 and sys.argv[3] == "adaptive"
report = {"status": "failed", "adaptive": adaptive, "samples": [], "checkpoints": []}
driver = server = None

class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

VISIBLE = """
return Array.from(document.querySelectorAll(arguments[0])).some(v=>{
 const r=v.getBoundingClientRect();
 return (v.currentSrc===arguments[1] || v.src===arguments[1]) &&
 r.width>0 && r.height>0 && v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
 (v.tagName==='VIDEO' ? v.readyState>=2 && !v.paused && v.currentTime>=.15 : v.naturalWidth===1200);
});
"""
SNAPSHOT = """
return {
 documentToken: window.ciSessionToken,
 elements: document.getElementsByTagName('*').length,
 images: document.images.length,
 videos: document.querySelectorAll('video').length,
 iframes: document.querySelectorAll('iframe').length,
 activeVideos: Array.from(document.querySelectorAll('video')).filter(v=>!v.paused).length,
 videoSources: Array.from(document.querySelectorAll('video')).filter(v=>v.getAttribute('src')).length,
 resourceEntries: performance.getEntriesByType('resource').length
};
"""

def browser_rss():
    # Linux process tree rooted at geckodriver; aggregate RSS is not JS heap
    # and may double-count shared pages. No forced garbage collection.
    try:
        rows = subprocess.check_output(["ps", "-eo", "pid=,ppid=,rss="], text=True)
        processes = [tuple(map(int, row.split())) for row in rows.splitlines()]
        ids = {driver.service.process.pid}
        while True:
            expanded = ids | {pid for pid, parent, rss in processes if parent in ids}
            if expanded == ids:
                break
            ids = expanded
        return sum(rss for pid, parent, rss in processes if pid in ids)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None

try:
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        xpi = root / "candidate.xpi"
        with zipfile.ZipFile(sys.argv[1]) as src, zipfile.ZipFile(xpi, "w") as dst:
            for entry in src.infolist():
                data = src.read(entry.filename)
                if entry.filename == "defaults.jsn":
                    prefs = json.loads(data)
                    prefs["tls"]["sieveAutoUpdate"] = False
                    if adaptive:
                        assert prefs["hz"]["adaptiveHover"] is False
                        prefs["hz"]["adaptiveHover"] = True
                    data = json.dumps(prefs).encode()
                dst.writestr(copy.copy(entry), data)
        Image.new("RGB", (160,90), (60,100,140)).save(root/"thumb.jpg")
        Image.new("RGB", (1200,800), (90,140,60)).save(root/"large.jpg")
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","lavfi","-i",
                        "testsrc2=size=640x360:rate=30","-t","4","-c:v","libx264",
                        "-pix_fmt","yuv420p","-movflags","+faststart","-an",str(root/"video.mp4")],check=True)
        # Keep a visible target and away area independent of gallery size.
        for count in (100,1000,5000,10000):
            cards=''.join(f'<a href="large.jpg?gallery={i}"><img loading="lazy" width="32" height="18" src="thumb.jpg"></a>' for i in range(count))
            (root/f"page-{count}.html").write_text(
                '<!doctype html><body style="padding:60px">'
                '<a id="target" href="large.jpg"><img src="thumb.jpg"></a>'
                '<div id="away" style="position:fixed;right:30px;bottom:30px;width:100px;height:100px;background:white;z-index:999">Away</div>'
                '<section id="gallery" style="margin-top:100px">'+cards+'</section></body>')

        server = ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=tmp))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        options = webdriver.FirefoxOptions()
        options.add_argument("-headless")
        options.set_preference("media.autoplay.default",0)
        driver = webdriver.Firefox(options=options)
        driver.set_window_size(1280,900)
        report["firefox_version"] = driver.capabilities.get("browserVersion")
        driver.install_addon(str(xpi),temporary=True)
        base = f"http://127.0.0.1:{server.server_port}"
        wait = WebDriverWait(driver,20,poll_frequency=.04)
        def move(element):
            ActionChains(driver,duration=0).move_to_element(element).perform()
        def preview(kind, index):
            url = base + ("/video.mp4" if kind=="video" else "/large.jpg") + f"?trial={index}"
            # Replace only the target, avoiding element-local URL cache reuse.
            # Fixed page size; no retained WebDriver elements across iterations.
            driver.execute_script("""
                const old=document.getElementById('target');
                const a=old.cloneNode(true); a.href=arguments[0]; old.replaceWith(a);
            """,url)
            target = driver.find_element(By.CSS_SELECTOR,"#target img")
            start=time.monotonic()
            move(target)
            wait.until(lambda d:d.execute_script(VISIBLE,"video" if kind=="video" else "img",url))
            elapsed=(time.monotonic()-start)*1000
            move(away)
            time.sleep(.65)
            state=driver.execute_script(SNAPSHOT)
            assert state["documentToken"]=="long-session",state
            assert state["activeVideos"]==0 and state["videoSources"]==0,state
            return {"index":index,"kind":kind,"verified_preview_ms":elapsed,**state}
        for scenario in ("static","dynamic"):
            for count in (100,1000,5000,10000):
                if scenario=="static" or count==100:
                    started=time.monotonic()
                    driver.get(base+f"/page-{count}.html")
                    load_ms=(time.monotonic()-started)*1000
                    away=driver.find_element(By.ID,"away")
                    driver.execute_script("window.ciSessionToken='long-session';")
                    move(away)
                    previous=count
                else:
                    load_ms=None
                    previous=report["checkpoints"][-1]["gallery_links"]
                mutation_ms=driver.execute_script("""
                    const gallery=document.getElementById('gallery'), n=arguments[0];
                    const start=performance.now(), fragment=document.createDocumentFragment();
                    for(let i=gallery.children.length;i<n;i++){
                        const a=document.createElement('a'), img=document.createElement('img');
                        a.href='large.jpg?gallery='+i;
                        img.loading='lazy'; img.width=32; img.height=18; img.src='thumb.jpg';
                        a.append(img); fragment.append(a);
                    }
                    gallery.append(fragment);
                    return performance.now()-start;
                """,count)
                assert driver.execute_script("return document.getElementById('gallery').children.length")==count
                # First preview captures cold/after-mutation responsiveness separately.
                for i in range(6):
                    sample=preview("video" if i%3==2 else "image",f"{scenario}-{count}-{i}")
                    sample.update(scenario=scenario,gallery_links=count)
                    report["samples"].append(sample)
                state=driver.execute_script(SNAPSHOT)
                state.update(scenario=scenario,gallery_links=count,page_load_ms=load_ms,
                             mutation_ms=mutation_ms, browser_tree_rss_kib=browser_rss())
                report["checkpoints"].append(state)
                print("Large page checkpoint:",json.dumps(state),flush=True)
                print("Large page samples:",json.dumps(report["samples"][-6:]),flush=True)
                out.write_text(json.dumps(report,indent=2))
        report["status"]="passed"
except Exception as e:
    report["error"]=repr(e)
    raise
finally:
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(json.dumps(report,indent=2))
    if driver:
        driver.quit()
    if server:
        server.shutdown()
        server.server_close()
