"""Controlled native video benchmark; no production instrumentation."""
import copy
import zipfile
import functools
import json
import pathlib
import re
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from PIL import Image
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

out=pathlib.Path(sys.argv[2])
out.parent.mkdir(parents=True,exist_ok=True)
adaptive=len(sys.argv)>3 and sys.argv[3]=="adaptive"
with zipfile.ZipFile(sys.argv[1]) as package:
    dispatch_guard=b"function canReuseHoverResolve(" in package.read("includes/content.js")
report={"status":"failed","samples":[],"groups":[],"adaptive":adaptive,"brief_samples":[],"replay_samples":[],"abandon_samples":[],"resolved_samples":[],"compatibility_samples":[]}
requests=[]
resolver_requests=[]
lock=threading.Lock()
driver=server=None

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        parsed=urlsplit(self.path)
        if parsed.path=="/ci-video-resolve":
            with lock: resolver_requests.append(self.path)
            time.sleep(.12)
            if "fail=1" in parsed.query:
                self.send_error(503,"Controlled resolver failure")
                return
            body=(f"http://127.0.0.1:{self.server.server_port}/fast.mp4?"+parsed.query).encode()
            try:
                self.send_response(200)
                self.send_header("Content-Type","text/plain")
                self.send_header("Content-Length",str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError,ConnectionResetError):
                pass
            return
        if parsed.path not in ("/fast.mp4","/tail.mp4","/long.mp4","/sound.mp4","/sound.webm"):
            return super().do_GET()
        data=(pathlib.Path(self.directory)/parsed.path[1:]).read_bytes()
        start,end=0,len(data)-1
        header=self.headers.get("Range")
        if header:
            m=re.fullmatch(r"bytes=(\d+)-(\d*)",header)
            if not m or int(m[1])>=len(data):
                self.send_response(416)
                self.send_header("Content-Range",f"bytes */{len(data)}")
                self.end_headers()
                return
            start=int(m[1])
            end=min(end,int(m[2])) if m[2] else end
        body=data[start:end+1]
        record={"path":self.path,"range":header,"bytes_sent":0,"started":time.monotonic(),"finished":False,"disconnected":False}
        with lock: requests.append(record)
        # For loading cancellation tests, hold the response before sending
        # headers or media bytes. This gives WebDriver a reliable window to
        # leave after the request starts but before any frame can be decoded.
        if "abandon=1" in parsed.query and ("case=loading_leave-" in parsed.query or "case=loading_switch-" in parsed.query):
            time.sleep(1.5)
        elif "slow=1" in parsed.query:
            time.sleep(.12)
        try:
            self.send_response(206 if header else 200)
            self.send_header("Content-Type","video/webm" if parsed.path.endswith(".webm") else "video/mp4")
            self.send_header("Accept-Ranges","bytes")
            self.send_header("Content-Length",str(len(body)))
            if header: self.send_header("Content-Range",f"bytes {start}-{end}/{len(data)}")
            self.end_headers()
            for offset in range(0,len(body),32768):
                chunk=body[offset:offset+32768]
                self.wfile.write(chunk)
                with lock: record["bytes_sent"]+=len(chunk)
                if "abandon=1" in parsed.query: time.sleep(len(chunk)/(256*1024))
                elif "slow=1" in parsed.query: time.sleep(len(chunk)/(2*1024*1024))
        except (BrokenPipeError,ConnectionResetError):
            with lock: record["disconnected"]=True
        finally:
            with lock: record["finished"]=True
    def end_headers(self):
        # Repeat URL is an identity comparison, not a verified warm-cache test.
        # Only explicitly cacheable replay fixtures allow browser caching.
        cacheable=urlsplit(self.path).path in ("/fast.mp4","/tail.mp4") and "cache=public" in urlsplit(self.path).query.split("&")
        self.send_header("Cache-Control","public, max-age=600" if cacheable else "no-store")
        super().end_headers()

OBSERVE=r"""
const target=arguments[0],url=arguments[1];
window.ciVideo={hover:null,source:null,metadata:null,data:null,canplay:null,playing:null,frame:null,visible:null,waiting:0,stalled:0,errors:0,wrong:0};
const t=window.ciVideo;
target.addEventListener("pointerenter",()=>{t.hover=performance.now()},{once:true});
function matches(v){return v instanceof HTMLVideoElement && (v.currentSrc===url||v.src===url);}
for(const event of ["loadstart","loadedmetadata","loadeddata","canplay","playing","waiting","stalled","error"]){
 document.addEventListener(event,e=>{
  const v=e.target;
  if(!matches(v)||t.hover===null)return;
  const now=performance.now();
  const fields={loadstart:"source",loadedmetadata:"metadata",loadeddata:"data",canplay:"canplay",playing:"playing"};
  const k=fields[event];
  if(k&&t[k]===null)t[k]=now;
  if(event==="waiting")t.waiting++;
  if(event==="stalled")t.stalled++;
  if(event==="error")t.errors++;
 },true);
}
let registered=null;
function poll(){
 if(t.hover!==null){
  for(const v of document.querySelectorAll("video")){
   if(!matches(v))continue;
   if(registered!==v&&typeof v.requestVideoFrameCallback==="function"){
    registered=v;
    v.requestVideoFrameCallback(()=>{if(matches(v)&&t.frame===null)t.frame=performance.now();});
   }
   const r=v.getBoundingClientRect();
   if(v.readyState>=2&&v.videoWidth===640&&v.videoHeight===360&&r.width>0&&r.height>0&&v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&t.visible===null)t.visible=performance.now();
  }
 }
 requestAnimationFrame(poll);
}
requestAnimationFrame(poll);
"""
try:
    with tempfile.TemporaryDirectory() as tmp:
        root=pathlib.Path(tmp)
        xpi=root/"candidate.xpi"
        # Add a deterministic resolver fixture to all temporary benchmark packages.
        # Exercise the actual extension resolver and player, not a substitute.
        with zipfile.ZipFile(sys.argv[1]) as src, zipfile.ZipFile(xpi,"w") as dst:
            for entry in src.infolist():
                data=src.read(entry.filename)
                if entry.filename=="defaults.jsn":
                    prefs=json.loads(data)
                    prefs["tls"]["sieveAutoUpdate"]=False
                    if adaptive:
                        assert prefs["hz"]["adaptiveHover"] is False
                        prefs["hz"]["adaptiveHover"]=True
                    data=json.dumps(prefs).encode()
                elif entry.filename=="sieve.jsn":
                    rules=json.loads(data)
                    rules={"CI_Video_Resolver":{"link":r"^127\.0\.0\.1:\d+/ci-video-resolve\?case=","res":":\nreturn $._;"},**rules}
                    data=json.dumps(rules).encode()
                dst.writestr(copy.copy(entry),data)
        # Same encoded stream, different MP4 metadata placement.
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","lavfi","-i","testsrc2=size=640x360:rate=30","-t","6","-c:v","libx264","-preset","fast","-pix_fmt","yuv420p","-an",str(root/"tail.mp4")],check=True)
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",str(root/"tail.mp4"),"-c","copy","-movflags","+faststart",str(root/"fast.mp4")],check=True)
        # Long fast-start fixture gives an active, throttled transfer after departure.
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","lavfi","-i","testsrc2=size=640x360:rate=30","-t","30","-c:v","libx264","-preset","fast","-pix_fmt","yuv420p","-an","-movflags","+faststart",str(root/"long.mp4")],check=True)
        # Native video with audio tracks, using the same picture in two containers.
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",str(root/"fast.mp4"),"-f","lavfi","-i","sine=frequency=440:sample_rate=48000","-c:v","copy","-c:a","aac","-shortest","-movflags","+faststart",str(root/"sound.mp4")],check=True)
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",str(root/"sound.mp4"),"-c:v","libvpx-vp9","-deadline","realtime","-cpu-used","6","-b:v","700k","-c:a","libopus",str(root/"sound.webm")],check=True)
        Image.new("RGB",(160,90),(60,100,140)).save(root/"thumb.jpg")
        Image.new("RGB",(1200,800),(60,100,140)).save(root/"warm.jpg")
        (root/"index.html").write_text('<!doctype html><body style="padding:60px"><a href="warm.jpg" id="warm"><img src="thumb.jpg"></a><a href="fast.mp4" id="target" style="margin-left:100px"><img src="thumb.jpg"></a><a href="fast.mp4" id="second" style="margin-left:100px"><img src="thumb.jpg"></a><div id="away" style="position:fixed;right:30px;bottom:30px;width:100px;height:100px">Away</div></body>')
        server=ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=tmp))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        options=webdriver.FirefoxOptions()
        options.add_argument("-headless")
        options.set_preference("media.autoplay.default",0)
        driver=webdriver.Firefox(options=options)
        driver.set_window_size(1280,900)
        report["firefox_version"]=driver.capabilities.get("browserVersion")
        driver.install_addon(str(xpi),temporary=True)
        base=f"http://127.0.0.1:{server.server_port}"
        wait=WebDriverWait(driver,15,poll_frequency=.04)
        for layout in ("fast","tail"):
            for slow in (False,True):
                for repeat in (False,True):
                    for trial in range(5):
                        path=f"/{layout}.mp4?slow={int(slow)}&trial="+("repeat" if repeat else str(trial))
                        driver.get(base+"/index.html")
                        away=driver.find_element(By.ID,"away")
                        warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                        target=driver.find_element(By.CSS_SELECTOR,"#target img")
                        driver.execute_script("arguments[0].parentNode.href=arguments[1]",target,base+path)
                        ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                        wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                        ActionChains(driver,duration=0).move_to_element(away).perform()
                        time.sleep(.5)
                        with lock: before=len(requests)
                        driver.execute_script(OBSERVE,target,base+path)
                        ActionChains(driver,duration=0).move_to_element(target).perform()
                        wait.until(lambda d:d.execute_script("return window.ciVideo.visible!==null&&window.ciVideo.playing!==null"))
                        # Verify actual playback progression, not just a playing event.
                        wait.until(lambda d:d.execute_script("return Array.from(document.querySelectorAll('video')).some(v=>v.currentSrc===arguments[0]&&v.currentTime>=.25&&!v.paused)",base+path))
                        obs=driver.execute_script("return window.ciVideo")
                        ActionChains(driver,duration=0).move_to_element(away).perform()
                        time.sleep(.65)
                        with lock: rows=[dict(r) for r in requests[before:] if r["path"]==path]
                        sample={"layout":layout,"slow":slow,"repeat":repeat,"trial":trial,
                            "http_requests":len(rows),"range_requests":sum(bool(r["range"]) for r in rows),
                            "bytes_sent":sum(r["bytes_sent"] for r in rows),"waiting":obs["waiting"],"stalled":obs["stalled"],"errors":obs["errors"]}
                        for k in ("source","metadata","data","canplay","playing","frame","visible"):
                            sample[k+"_ms"]=obs[k]-obs["hover"] if obs[k] is not None and obs["hover"] is not None else None
                        report["samples"].append(sample)
                        print("Video sample:",json.dumps(sample),flush=True)
                        assert sample["visible_ms"] is not None and sample["playing_ms"] is not None and not obs["errors"],sample
                        assert rows,sample
                    group=[s for s in report["samples"] if (s["layout"],s["slow"],s["repeat"])==(layout,slow,repeat)]
                    report["groups"].append({"layout":layout,"slow":slow,"repeat":repeat,"n":len(group),
                        "visible_ms":statistics.median(s["visible_ms"] for s in group),
                        "playing_ms":statistics.median(s["playing_ms"] for s in group),
                        "http_requests":sum(s["http_requests"] for s in group),
                        "range_requests":sum(s["range_requests"] for s in group),
                        "bytes_sent":sum(s["bytes_sent"] for s in group)})
        # Brief pass-over qualification for native videos.
        # No request is allowed during a 100/200ms pass-over.
        for dwell in (100,200):
            for trial in range(5):
                path=f"/fast.mp4?slow=0&brief={dwell}-{trial}"
                driver.get(base+"/index.html")
                away=driver.find_element(By.ID,"away")
                warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                target=driver.find_element(By.CSS_SELECTOR,"#target img")
                driver.execute_script("arguments[0].parentNode.href=arguments[1]",target,base+path)
                ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.5)
                with lock: before=len(requests)
                driver.execute_script(OBSERVE,target,base+path)
                ActionChains(driver,duration=0).move_to_element(target).pause(dwell/1000).move_to_element(away).perform()
                time.sleep(.65)
                obs=driver.execute_script("return window.ciVideo")
                with lock: rows=[dict(r) for r in requests[before:] if r["path"]==path]
                sample={"dwell_ms":dwell,"trial":trial,"requests":len(rows),"visible":obs["visible"] is not None,"playing":obs["playing"] is not None}
                report["brief_samples"].append(sample)
                print("Brief video hover:",json.dumps(sample),flush=True)
                assert obs["hover"] is not None and not rows and not sample["visible"] and not sample["playing"],sample
        # Same-document replay: unlike previous repeat-URL trials, keep the actual
        # player and content-script document alive across both playback attempts.
        replay_cases=[(policy,scenario) for policy in ("no-store","public") for scenario in ("same_target","different_target_same_url","different_url")]
        for cache_policy,scenario in replay_cases:
            for trial in range(5):
                first_path=f"/fast.mp4?slow=1&cache={cache_policy}&replay={scenario}-{trial}-a"
                second_path=first_path if scenario!="different_url" else f"/fast.mp4?slow=1&cache={cache_policy}&replay={scenario}-{trial}-b"
                driver.get(base+"/index.html")
                away=driver.find_element(By.ID,"away")
                warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                first=driver.find_element(By.CSS_SELECTOR,"#target img")
                second=first if scenario=="same_target" else driver.find_element(By.CSS_SELECTOR,"#second img")
                driver.execute_script("arguments[0].parentNode.href=arguments[1];arguments[2].parentNode.href=arguments[3]",first,base+first_path,second,base+second_path)
                ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.5)
                for phase,target,path in (("first",first,first_path),("replay",second,second_path)):
                    with lock: before=len(requests)
                    driver.execute_script(OBSERVE,target,base+path)
                    ActionChains(driver,duration=0).move_to_element(target).perform()
                    # A retained player may already have decoded data; require the
                    # correct visible video and advancing playback, not a fresh event.
                    wait.until(lambda d:d.execute_script("""
                        return Array.from(document.querySelectorAll('video')).some(v=>{
                            const r=v.getBoundingClientRect();
                            return v.currentSrc===arguments[0]&&v.readyState>=2&&v.videoWidth===640&&v.videoHeight===360&&r.width>0&&r.height>0&&v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&!v.paused;
                        });""",base+path))
                    position=driver.execute_script("return Array.from(document.querySelectorAll('video')).find(v=>v.currentSrc===arguments[0]).currentTime",base+path)
                    wait.until(lambda d:d.execute_script("return Array.from(document.querySelectorAll('video')).some(v=>v.currentSrc===arguments[0]&&!v.paused&&v.currentTime>arguments[1]+.15)",base+path,position))
                    obs=driver.execute_script("return window.ciVideo")
                    ActionChains(driver,duration=0).move_to_element(away).perform()
                    time.sleep(.65)
                    lifecycle=driver.execute_script("""return Array.from(document.querySelectorAll('video')).map(v=>({paused:v.paused,hasSource:!!v.getAttribute('src'),readyState:v.readyState,networkState:v.networkState,visible:v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})}));""")
                    with lock: rows=[dict(r) for r in requests[before:] if r["path"]==path]
                    sample={"cache_policy":cache_policy,"scenario":scenario,"trial":trial,"phase":phase,
                        "visible_ms":obs["visible"]-obs["hover"] if obs["visible"] is not None and obs["hover"] is not None else None,
                        "http_requests":len(rows),"bytes_sent":sum(r["bytes_sent"] for r in rows),
                        "position_at_observation":position,"errors":obs["errors"],
                        "after_hide":lifecycle,"hidden_playing":sum(not v["paused"] and not v["visible"] for v in lifecycle)}
                    report["replay_samples"].append(sample)
                    print("Video replay:",json.dumps(sample),flush=True)
                    assert sample["visible_ms"] is not None and not obs["errors"],sample
                    assert sample["hidden_playing"]==0,sample
                    assert all(v["paused"] and not v["hasSource"] for v in lifecycle),sample
                    # Cacheable replays may legitimately have zero HTTP requests.
                    # First playback and a distinct URL must reach the server.
                    if phase=="first" or scenario=="different_url": assert rows,sample
        # Cancel while the HTTP request is active, and after playback has begun.
        # Observe transfer settlement separately from browser player cleanup.
        for scenario in ("loading_leave","playing_leave","loading_switch"):
            for trial in range(5):
                path=f"/long.mp4?abandon=1&case={scenario}-{trial}"
                other=f"/fast.mp4?switch={scenario}-{trial}"
                driver.get(base+"/index.html")
                away=driver.find_element(By.ID,"away")
                warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                target=driver.find_element(By.CSS_SELECTOR,"#target img")
                second=driver.find_element(By.CSS_SELECTOR,"#second img")
                driver.execute_script("arguments[0].parentNode.href=arguments[1];arguments[2].parentNode.href=arguments[3]",target,base+path,second,base+other)
                ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.5)
                with lock: before=len(requests)
                driver.execute_script(OBSERVE,target,base+path)
                ActionChains(driver,duration=0).move_to_element(target).perform()
                def active_transfer(_):
                    with lock: return any(r["path"]==path and not r["finished"] for r in requests[before:])
                wait.until(active_transfer)
                if scenario=="playing_leave":
                    wait.until(lambda d:d.execute_script("return window.ciVideo.visible!==null&&window.ciVideo.playing!==null"))
                initial=driver.execute_script("return window.ciVideo")
                with lock:
                    at_departure=sum(r["bytes_sent"] for r in requests[before:] if r["path"]==path)
                    active=any(r["path"]==path and not r["finished"] for r in requests[before:])
                assert active,{"scenario":scenario,"error":"transfer finished before departure"}
                if scenario.startswith("loading"):
                    assert initial["visible"] is None,{"scenario":scenario,"error":"already visible before departure"}
                if scenario=="loading_switch":
                    driver.execute_script(OBSERVE,second,base+other)
                    ActionChains(driver,duration=0).move_to_element(second).perform()
                    wait.until(lambda d:d.execute_script("return window.ciVideo.visible!==null&&window.ciVideo.playing!==null"))
                else:
                    ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(2.0)
                lifecycle=driver.execute_script("""return Array.from(document.querySelectorAll('video')).map(v=>({paused:v.paused,src:v.getAttribute('src'),visible:v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})}));""")
                with lock: rows=[dict(r) for r in requests[before:] if r["path"]==path]
                sample={"scenario":scenario,"trial":trial,"bytes_at_departure":at_departure,
                    "bytes_after_departure":sum(r["bytes_sent"] for r in rows)-at_departure,
                    "active_transfers_after_observation":sum(not r["finished"] for r in rows),
                    "disconnected_transfers":sum(r["disconnected"] for r in rows),
                    "file_bytes":(root/"long.mp4").stat().st_size,
                    "requests":len(rows),"player_state":lifecycle}
                report["abandon_samples"].append(sample)
                print("Video abandon:",json.dumps(sample),flush=True)
                assert not any(v["src"]==base+path for v in lifecycle),sample
                if scenario=="loading_switch":
                    assert any(v["src"]==base+other and not v["paused"] and v["visible"] for v in lifecycle),sample
                else:
                    assert all(v["paused"] and not v["src"] for v in lifecycle),sample
                # Transport settlement and excess bytes are informational for now.
                ActionChains(driver,duration=0).move_to_element(away).perform()
        # Actual network resolution followed by native video playback.
        # Distinct URLs isolate the first request from any browser cache.
        for scenario in ("play","brief","switch"):
            for trial in range(5):
                query=f"case={scenario}-{trial}&slow=1"
                resolver_path="/ci-video-resolve?"+query
                media_path="/fast.mp4?"+query
                other=f"/fast.mp4?resolved-switch={trial}"
                driver.get(base+"/index.html")
                away=driver.find_element(By.ID,"away")
                warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                target=driver.find_element(By.CSS_SELECTOR,"#target img")
                second=driver.find_element(By.CSS_SELECTOR,"#second img")
                driver.execute_script("arguments[0].parentNode.href=arguments[1];arguments[2].parentNode.href=arguments[3]",target,base+resolver_path,second,base+other)
                ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.5)
                with lock: before=len(requests); rb=len(resolver_requests)
                driver.execute_script(OBSERVE,target,base+media_path)
                if scenario=="brief":
                    ActionChains(driver,duration=0).move_to_element(target).pause(.1).move_to_element(away).perform()
                    time.sleep(.65)
                else:
                    ActionChains(driver,duration=0).move_to_element(target).perform()
                    if scenario=="switch":
                        def resolution_started(_):
                            with lock: return resolver_path in resolver_requests[rb:]
                        wait.until(resolution_started)
                        # Track abandoned and replacement observations separately.
                        driver.execute_script("window.ciAbandoned=window.ciVideo")
                        driver.execute_script(OBSERVE,second,base+other)
                        ActionChains(driver,duration=0).move_to_element(second).perform()
                        wait.until(lambda d:d.execute_script("return window.ciVideo.visible!==null&&window.ciVideo.playing!==null"))
                        time.sleep(.5)
                    else:
                        wait.until(lambda d:d.execute_script("return window.ciVideo.visible!==null&&window.ciVideo.playing!==null"))
                obs=driver.execute_script("return window.ciVideo")
                abandoned=driver.execute_script("return window.ciAbandoned||null")
                if scenario!="brief":
                    expected=base+(other if scenario=="switch" else media_path)
                    wait.until(lambda d:d.execute_script("return Array.from(document.querySelectorAll('video')).some(v=>v.currentSrc===arguments[0]&&v.currentTime>=.15&&!v.paused)",expected))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.65)
                with lock:
                    nr=resolver_requests[rb:].count(resolver_path)
                    nm=sum(r["path"]==media_path for r in requests[before:])
                    nb=sum(r["path"]==other for r in requests[before:])
                sample={"scenario":scenario,"trial":trial,"resolver_requests":nr,"video_requests":nm,"replacement_requests":nb,
                    "visible_ms":obs["visible"]-obs["hover"] if obs["visible"] is not None and obs["hover"] is not None else None,
                    "abandoned_visible":bool(abandoned and abandoned["visible"] is not None),"errors":obs["errors"]}
                report["resolved_samples"].append(sample)
                print("Resolved video:",json.dumps(sample),flush=True)
                assert obs["hover"] is not None and not obs["errors"],sample
                if scenario=="brief":
                    assert nr==nm==0 and sample["visible_ms"] is None and obs["playing"] is None,sample
                elif scenario=="play":
                    assert nr>=1 and nm>=1 and sample["visible_ms"] is not None,sample
                    if dispatch_guard: assert nr==1 and nm==1,sample
                else:
                    assert nr>=1 and nb>=1 and nm==0 and not sample["abandoned_visible"] and sample["visible_ms"] is not None,sample
        # Compatibility qualification: audio-bearing MP4 and WebM, plus
        # recovery to a fresh network-resolved video after a failed request.
        for scenario in ("mp4_audio","webm_audio","resolver_failure_recovery"):
            for trial in range(5):
                media_path=("/sound.webm" if scenario=="webm_audio" else "/sound.mp4")+f"?compat={scenario}-{trial}"
                resolver_path=f"/ci-video-resolve?case=compat-fail-{trial}&fail=1"
                recover_path=f"/ci-video-resolve?case=compat-recover-{trial}"
                if scenario=="resolver_failure_recovery": media_path=f"/fast.mp4?case=compat-recover-{trial}"
                driver.get(base+"/index.html")
                away=driver.find_element(By.ID,"away")
                warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                target=driver.find_element(By.CSS_SELECTOR,"#target img")
                second=driver.find_element(By.CSS_SELECTOR,"#second img")
                driver.execute_script("arguments[0].parentNode.href=arguments[1];arguments[2].parentNode.href=arguments[3]",target,base+(resolver_path if scenario=="resolver_failure_recovery" else media_path),second,base+recover_path)
                ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.5)
                with lock: before=len(requests); rb=len(resolver_requests)
                if scenario=="resolver_failure_recovery":
                    ActionChains(driver,duration=0).move_to_element(target).perform()
                    def failed_request_started(_):
                        with lock: return resolver_path in resolver_requests[rb:]
                    wait.until(failed_request_started)
                    time.sleep(.65)
                    assert not driver.execute_script("return Array.from(document.querySelectorAll('video')).some(v=>!v.paused&&v.readyState>=2)")
                    ActionChains(driver,duration=0).move_to_element(away).perform()
                    time.sleep(.5)
                    target=second
                driver.execute_script(OBSERVE,target,base+media_path)
                ActionChains(driver,duration=0).move_to_element(target).perform()
                wait.until(lambda d:d.execute_script("return window.ciVideo.visible!==null&&window.ciVideo.playing!==null"))
                wait.until(lambda d:d.execute_script("return Array.from(document.querySelectorAll('video')).some(v=>v.currentSrc===arguments[0]&&v.currentTime>=.25&&!v.paused)",base+media_path))
                player=driver.execute_script("""const v=Array.from(document.querySelectorAll('video')).find(v=>v.currentSrc===arguments[0]);
                    return {volume:v.volume,muted:v.muted,width:v.videoWidth,height:v.videoHeight,hasAudio:typeof v.mozHasAudio==='boolean'?v.mozHasAudio:null};""",base+media_path)
                obs=driver.execute_script("return window.ciVideo")
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.65)
                lifecycle=driver.execute_script("return Array.from(document.querySelectorAll('video')).map(v=>({paused:v.paused,source:v.getAttribute('src')}))")
                with lock:
                    failed=resolver_requests[rb:].count(resolver_path)
                    recovered=resolver_requests[rb:].count(recover_path)
                    media=sum(r["path"]==media_path for r in requests[before:])
                sample={"scenario":scenario,"trial":trial,"visible_ms":obs["visible"]-obs["hover"],"errors":obs["errors"],"player":player,
                    "failed_resolver_requests":failed,"recovery_resolver_requests":recovered,"media_requests":media,"after_hide":lifecycle}
                report["compatibility_samples"].append(sample)
                print("Video compatibility:",json.dumps(sample),flush=True)
                assert not obs["errors"] and media>=1 and player["width"]==640 and player["height"]==360,sample
                assert lifecycle and all(v["paused"] and not v["source"] for v in lifecycle),sample
                if scenario=="resolver_failure_recovery":
                    assert failed>=1 and recovered>=1,sample
                    if dispatch_guard: assert failed==1 and recovered==1,sample
                else:
                    assert not player["muted"],sample
                    if player["hasAudio"] is not None: assert player["hasAudio"],sample
        report["status"]="passed"
        print("Video benchmark:",json.dumps(report["groups"]),flush=True)
except Exception as e:
    report["error"]=repr(e)
    raise
finally:
    out.write_text(json.dumps(report,indent=2))
    if driver: driver.quit()
    if server: server.shutdown();server.server_close()
