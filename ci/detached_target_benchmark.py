"""Firefox detached target retention observations with page-realm weak references."""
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
from selenium.webdriver.firefox.service import Service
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
        (root/"index.html").write_text("""<!doctype html><body style="padding:60px">
        <a id="target" href="large.jpg"><img src="thumb.jpg"></a>
        <div id="away" style="position:fixed;right:30px;bottom:30px;width:100px;height:100px">Away</div>
        </body>""")
        server = ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=tmp))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        options = webdriver.FirefoxOptions()
        options.add_argument("-headless")
        options.set_preference("media.autoplay.default",0)
        driver = webdriver.Firefox(options=options, service=Service(service_args=['--allow-system-access']))
        driver.set_window_size(1280,900)
        report["firefox_version"] = driver.capabilities.get("browserVersion")
        if "control" not in sys.argv[3:]:
            driver.install_addon(str(xpi),temporary=True)
        base = f"http://127.0.0.1:{server.server_port}"
        driver.get(base+"/index.html")
        wait = WebDriverWait(driver,15,poll_frequency=.04)
        away = driver.find_element(By.ID,"away")
        driver.execute_script("""
            window.ciSessionToken='long-session';
            const script=document.createElement('script');
            script.textContent=`
                (() => {
                    const refs={hovered:[],control:[],held:[]}, held=[];
                    document.addEventListener('ci-track',()=>{
                        const old=document.getElementById('target');
                        for(const node of [old,old.firstElementChild]) refs.hovered.push(new WeakRef(node));
                        const dummy=old.cloneNode(true);
                        document.body.appendChild(dummy);
                        for(const node of [dummy,dummy.firstElementChild]) refs.control.push(new WeakRef(node));
                        dummy.remove();
                        if(!held.length){
                            const positive=document.createElement('span');
                            held.push(positive); refs.held.push(new WeakRef(positive));
                        }
                    });
                    document.addEventListener('ci-count',()=>{
                        document.documentElement.dataset.ciCounts=JSON.stringify(Object.fromEntries(
                            Object.entries(refs).map(([k,list])=>[k,{total:list.length,alive:list.filter(ref=>ref.deref()!==undefined).length}])
                        ));
                    });
                })();
            `;
            document.documentElement.appendChild(script); script.remove();
        """)
        report["control"]="control" in sys.argv[3:]
        def count_refs():
            return json.loads(driver.execute_script("""
                document.dispatchEvent(new Event('ci-count'));
                return document.documentElement.dataset.ciCounts;
            """))
        def minimize_memory():
            # Privileged automation is limited to the disposable CI browser.
            # Keep the test tab alive and invoke the memory reporter directly.
            driver.set_context("chrome")
            try:
                driver.set_script_timeout(45)
                result=driver.execute_async_script("""
                    const done=arguments[arguments.length-1];
                    try {
                        const manager=Components.classes["@mozilla.org/memory-reporter-manager;1"]
                            .getService(Components.interfaces.nsIMemoryReporterManager);
                        manager.minimizeMemoryUsage(()=>done({ok:true}));
                    } catch(e) { done({ok:false,error:String(e)}); }
                """)
                assert result["ok"],result
            finally:
                driver.set_context("content")
            time.sleep(3)
        def move(element):
            ActionChains(driver,duration=0).move_to_element(element).perform()
        def preview(kind, index):
            url = base + ("/video.mp4" if kind=="video" else "/large.jpg") + f"?trial={index}"
            # Replace only the target, avoiding element-local URL cache reuse.
            # Fixed page size; no retained WebDriver elements across iterations.
            driver.execute_script("""
                document.dispatchEvent(new Event('ci-track'));
                const old=document.getElementById('target');
                const a=old.cloneNode(true); a.href=arguments[0]; old.replaceWith(a);
            """,url)
            target = driver.find_element(By.CSS_SELECTOR,"#target img")
            start=time.monotonic()
            move(target)
            if report["control"]:
                time.sleep(.4)
            else:
                wait.until(lambda d:d.execute_script(VISIBLE,"video" if kind=="video" else "img",url))
            elapsed=(time.monotonic()-start)*1000
            move(away)
            time.sleep(.65)
            state=driver.execute_script(SNAPSHOT)
            assert state["documentToken"]=="long-session",state
            assert state["activeVideos"]==0 and state["videoSources"]==0,state
            return {"index":index,"kind":kind,"verified_preview_ms":elapsed,**state}
        move(away)
        preview("image",-1)
        def checkpoint(index):
            state=driver.execute_script(SNAPSHOT)
            state.update(index=index, browser_tree_rss_kib=browser_rss(), before_minimize=count_refs())
            minimize_memory()
            state["after_minimize"]=count_refs()
            assert state["after_minimize"]["held"]["alive"]==1,state
            assert state["after_minimize"]["hovered"]["total"]==2*(index+1),state
            report["checkpoints"].append(state)
            print("Resource checkpoint:",json.dumps(state),flush=True)
        checkpoint(0)
        for i in range(120):
            sample=preview("video" if i%3==2 else "image",i)
            report["samples"].append(sample)
            if (i+1)%30==0:
                checkpoint(i+1)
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
