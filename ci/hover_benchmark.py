"""Test-only comparison of existing hover modes, not a user-intent classifier."""
import copy
import functools
import json
import pathlib
import statistics
import sys
import tempfile
import threading
import time
import zipfile
from collections import Counter
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from PIL import Image
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

MODES=(("baseline",False),("hoverBalanced",False),("hoverBalanced",True),("hoverResponsive",True),("hoverAdaptive",False))
DWELLS=(100,200,240,280,850)
TRIALS=5
counts=Counter()
lock=threading.Lock()
report={"status":"failed","samples":[],"groups":[]}
out=pathlib.Path(sys.argv[2])
out.parent.mkdir(parents=True,exist_ok=True)
driver=server=None

def prepare(source,dest):
    anchor='    window.addEventListener("mousemove", PVI.onInitMouseMove, true);'
    hook=r'''
    // Temporary benchmark control, excluded from shipping artifacts.
    doc.addEventListener("ci-hover-mode", function () {
        if (!cfg || !PVI.diagV2 || PVI.sievePending) return;
        var mode = doc.documentElement.getAttribute("data-ci-hover-mode");
        var override = doc.documentElement.getAttribute("data-ci-hover-override") === "true";
        var delay = Number(doc.documentElement.getAttribute("data-ci-hover-delay"));
        if (Number.isFinite(delay) && delay > 0) cfg.hz.delay = delay;
        PVI.diagV2.start(mode, override);
        doc.documentElement.setAttribute("data-ci-hover-ready", mode + ":" + override);
    });
'''
    with zipfile.ZipFile(source) as src, zipfile.ZipFile(dest,"w") as dst:
        for entry in src.infolist():
            data=src.read(entry.filename)
            if entry.filename=="defaults.jsn":
                prefs=json.loads(data)
                prefs["hz"].update(delay=300,delayOnIdle=True,preload=1)
                prefs["tls"]["sieveAutoUpdate"]=False
                data=json.dumps(prefs).encode()
            elif entry.filename=="sieve.jsn":
                # Actual content resolver executes this deterministic local fixture.
                rules=json.loads(data)
                rules={"CI_Network_Hover":{"link":r"^127\.0\.0\.1:\d+/ci-resolve\?trial=","res":":\nreturn $._;"},**rules}
                data=json.dumps(rules).encode()
            elif entry.filename=="includes/content.js":
                code=data.decode()
                assert code.count(anchor)==1,"Hover control anchor changed"
                data=code.replace(anchor,hook+anchor).encode()
            dst.writestr(copy.copy(entry),data)

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path=="/ci-resolve":
            with lock: counts[self.path]+=1
            time.sleep(.12)
            body=(f"http://127.0.0.1:{self.server.server_port}/original.jpg?"+urlsplit(self.path).query).encode()
            self.send_response(200)
            self.send_header("Content-Type","text/plain")
            self.send_header("Content-Length",str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if urlsplit(self.path).path=="/original.jpg":
            with lock: counts[self.path]+=1
        return super().do_GET()
    def end_headers(self):
        self.send_header("Cache-Control","no-store")
        super().end_headers()

OBSERVE=r"""
const target=arguments[0], expected=arguments[1];
window.ciHover={enter:null,leave:null,visible:null,wrong:0,moves:[]};
target.addEventListener("pointerenter",()=>{window.ciHover.enter=performance.now()},{once:true});
// A preview can cover the target and fire pointerleave without physical motion.
// Measure the actual departure into the known neutral region instead.
const away=document.getElementById("away");
document.addEventListener("pointermove",event=>{
 const t=window.ciHover, r=away.getBoundingClientRect();
 if(t.enter!==null && t.leave===null && event.clientX>=r.left &&
    event.clientX<r.right && event.clientY>=r.top && event.clientY<r.bottom){
   t.leave=performance.now();
 } else if(t.enter!==null && t.leave===null){
   t.moves.push({at:performance.now(),x:event.clientX,y:event.clientY});
 }
},true);
function poll(){
 const t=window.ciHover;
 if(t.enter!==null){
   for(const img of document.images){
     const r=img.getBoundingClientRect();
     if(img.naturalWidth===1200&&img.naturalHeight===800&&r.width>0&&r.height>0&&img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})){
       if(img.currentSrc!==expected)t.wrong++;
       else if(t.visible===null)t.visible=performance.now();
     }
   }
 }
 requestAnimationFrame(poll);
}
requestAnimationFrame(poll);
"""

try:
    with tempfile.TemporaryDirectory() as tmp:
        root=pathlib.Path(tmp)
        xpi=root/"test.xpi"
        prepare(sys.argv[1],xpi)
        Image.new("RGB",(1200,800),(30,120,200)).save(root/"original.jpg")
        Image.new("RGB",(160,100),(90,100,110)).save(root/"thumb.jpg")
        (root/"index.html").write_text("""<!doctype html><body style="padding:60px">
        <a href="original.jpg?warmup=1" id="warm"><img src="thumb.jpg" width="160" height="100"></a>
        <a href="original.jpg?trial=0" id="target" style="margin-left:80px"><img src="thumb.jpg" width="160" height="100"></a>
        <div id="away" style="position:fixed;right:30px;bottom:30px;width:100px;height:100px">Away</div></body>""")
        server=ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=tmp))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        options=webdriver.FirefoxOptions()
        options.add_argument("-headless")
        driver=webdriver.Firefox(options=options)
        driver.set_window_size(1280,900)
        report["firefox_version"]=driver.capabilities.get("browserVersion")
        driver.install_addon(str(xpi),temporary=True)
        wait=WebDriverWait(driver,15,poll_frequency=.05)
        scenarios=[(mode,override,False,300,motion,dwell) for mode,override in MODES for motion,dwell in [(False,d) for d in DWELLS]+[(True,850)]]
        scenarios += [(mode,False,True,300,False,dwell) for mode in ("baseline","hoverAdaptive") for dwell in (100,200,850)]
        scenarios += [(mode,False,False,delay,False,1200) for mode in ("baseline","hoverAdaptive") for delay in (150,900)]
        for mode,override,network,delay,motion,dwell in scenarios:
            for trial in range(TRIALS):
                key=f"{mode}-{override}-{network}-{delay}-{motion}-{dwell}-{trial}"
                path="/original.jpg?trial="+key
                base=f"http://127.0.0.1:{server.server_port}"
                driver.get(base+"/index.html")
                away=driver.find_element(By.ID,"away")
                warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                target=driver.find_element(By.CSS_SELECTOR,"#target img")
                resolver_path="/ci-resolve?trial="+key
                driver.execute_script("arguments[0].parentNode.href=arguments[1]",target,base+(resolver_path if network else path))
                # Warm up lazy initialization using a different media target.
                ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                ActionChains(driver,duration=0).move_to_element(away).perform()
                time.sleep(.5)
                driver.execute_script("""document.documentElement.setAttribute('data-ci-hover-mode',arguments[0]);
                document.documentElement.setAttribute('data-ci-hover-override',String(arguments[1]));
                document.documentElement.setAttribute('data-ci-hover-delay',String(arguments[2]));
                document.dispatchEvent(new Event('ci-hover-mode'));""",mode,override,delay)
                wait.until(lambda d:d.execute_script("return document.documentElement.getAttribute('data-ci-hover-ready')") == mode+':'+str(override).lower())
                driver.execute_script(OBSERVE,target,base+path)
                if motion:
                    # Stay within the thumbnail while moving every 100 ms.
                    # Then stop for 450 ms, allowing even the idle timer to fire.
                    chain=ActionChains(driver,duration=0).move_to_element(target)
                    for offset in (10,-20,20,-10):
                        chain.pause(.1).move_by_offset(offset,0)
                    chain.pause(.45).move_to_element(away).perform()
                else:
                    ActionChains(driver,duration=0).move_to_element(target).pause(dwell/1000).move_to_element(away).perform()
                time.sleep(.65)
                obs=driver.execute_script("return window.ciHover")
                assert obs["enter"] is not None and obs["leave"] is not None,obs
                actual=obs["leave"]-obs["enter"]
                assert actual>0 and abs(actual-dwell)<180,{"requested":dwell,"actual":actual,"observation":obs}
                visible=obs["visible"] is not None
                with lock:
                    requests=counts[path]
                    resolver_requests=counts[resolver_path]
                motion_events=[m for m in obs["moves"] if m["at"]-obs["enter"]>50]
                if motion: assert len(motion_events)>=4,obs
                last_move=max((m["at"] for m in motion_events),default=obs["enter"])
                sample={"mode":mode,"network":network,"configured_delay":delay,"resolver_requests":resolver_requests,"idle_override":override,"motion":motion,"motion_events":len(motion_events),
                    "visible_during_motion":motion and visible and obs["visible"]<last_move,
                    "last_move_to_visible_ms":obs["visible"]-last_move if visible else None,"requested_dwell_ms":dwell,"actual_dwell_ms":actual,
                    "trial":trial,"visible":visible,"visible_after_leave":visible and obs["visible"]>obs["leave"],
                    "latency_ms":obs["visible"]-obs["enter"] if visible else None,
                    "wrong_visible_frames":obs["wrong"],"http_requests":requests}
                report["samples"].append(sample)
                print(json.dumps(sample),flush=True)
                assert obs["wrong"]==0,sample
                if dwell>=850: assert visible and not sample["visible_after_leave"],sample
                if network and dwell>=850: assert resolver_requests>=1,sample
                if network and dwell<=200: assert resolver_requests==0 and not visible,sample
                if delay!=300: assert sample["latency_ms"]>=delay-35,sample
                if mode=="hoverAdaptive" and motion: assert not sample["visible_during_motion"],sample
                if mode=="hoverAdaptive" and dwell<=200: assert not visible,sample
            rows=[s for s in report["samples"] if s["mode"]==mode and s["network"]==network and s["configured_delay"]==delay and s["idle_override"]==override and s["motion"]==motion and s["requested_dwell_ms"]==dwell]
            times=[s["latency_ms"] for s in rows if s["visible"]]
            report["groups"].append({"mode":mode,"network":network,"configured_delay":delay,"resolver_requests":sum(s["resolver_requests"] for s in rows),"idle_override":override,"motion":motion,"visible_during_motion":sum(s["visible_during_motion"] for s in rows),"dwell_ms":dwell,"n":len(rows),
                "median_actual_dwell_ms":statistics.median(s["actual_dwell_ms"] for s in rows),
                "visible":len(times),"median_latency_ms":statistics.median(times) if times else None,
                "late_visible":sum(s["visible_after_leave"] for s in rows),
                "requests":sum(s["http_requests"] for s in rows)})
        # Compare like-for-like network hover medians on the same runner.
        baseline=next(g for g in report["groups"] if g["network"] and g["mode"]=="baseline" and g["dwell_ms"]==850)
        adaptive=next(g for g in report["groups"] if g["network"] and g["mode"]=="hoverAdaptive" and g["dwell_ms"]==850)
        delta=adaptive["median_latency_ms"]-baseline["median_latency_ms"]
        report["network_latency_guard"]={"baseline_ms":baseline["median_latency_ms"],
            "adaptive_ms":adaptive["median_latency_ms"],"delta_ms":delta,"max_regression_ms":100}
        print("Network latency guard:",json.dumps(report["network_latency_guard"]),flush=True)
        assert delta<=100,report["network_latency_guard"]
        report["status"]="passed"
        print("Hover benchmark:",json.dumps(report["groups"]),flush=True)
except Exception as e:
    report["error"]=repr(e)
    raise
finally:
    out.write_text(json.dumps(report,indent=2))
    if driver: driver.quit()
    if server: server.shutdown();server.server_close()
