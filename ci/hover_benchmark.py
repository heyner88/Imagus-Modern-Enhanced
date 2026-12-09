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
report={"status":"failed","samples":[],"groups":[],"switch_samples":[],"transition_samples":[]}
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
        var waitHide = doc.documentElement.getAttribute("data-ci-wait-hide");
        if (waitHide !== null) cfg.hz.waitHide = waitHide === "true";
        cfg.hz.adaptiveHover = mode === "productionAdaptive";
        if (mode === "productionAdaptive" || mode === "productionOff") PVI.diagV2.stop();
        else PVI.diagV2.start(mode, override);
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
            # Slow fixture ensures a resolver is genuinely in flight at departure.
            time.sleep(.7 if "switch-slow-" in self.path else .12)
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
        <a href="original.jpg?second=1" id="second" style="margin-left:80px"><img src="thumb.jpg" width="160" height="100"></a>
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
        scenarios += [(mode,False,False,delay,False,1200) for mode in ("baseline","hoverAdaptive","productionAdaptive","productionOff") for delay in (150,900)]
        scenarios += [(mode,False,False,300,motion,dwell) for mode in ("productionAdaptive","productionOff") for motion,dwell in [(False,d) for d in DWELLS]+[(True,850)]]
        scenarios += [(mode,False,True,300,False,dwell) for mode in ("productionAdaptive","productionOff") for dwell in (100,200,850)]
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
                if network and dwell>=850:
                    assert resolver_requests>=1,sample
                    if mode in ("baseline","hoverAdaptive","productionOff","productionAdaptive"): assert resolver_requests==1,sample
                if network and dwell<=200: assert resolver_requests==0 and not visible,sample
                if delay!=300: assert sample["latency_ms"]>=delay-35,sample
                if mode in ("hoverAdaptive","productionAdaptive") and motion: assert not sample["visible_during_motion"],sample
                if mode in ("hoverAdaptive","productionAdaptive") and dwell<=200: assert not visible,sample
            rows=[s for s in report["samples"] if s["mode"]==mode and s["network"]==network and s["configured_delay"]==delay and s["idle_override"]==override and s["motion"]==motion and s["requested_dwell_ms"]==dwell]
            times=[s["latency_ms"] for s in rows if s["visible"]]
            report["groups"].append({"mode":mode,"network":network,"configured_delay":delay,"resolver_requests":sum(s["resolver_requests"] for s in rows),"idle_override":override,"motion":motion,"visible_during_motion":sum(s["visible_during_motion"] for s in rows),"dwell_ms":dwell,"n":len(rows),
                "median_actual_dwell_ms":statistics.median(s["actual_dwell_ms"] for s in rows),
                "visible":len(times),"median_latency_ms":statistics.median(times) if times else None,
                "late_visible":sum(s["visible_after_leave"] for s in rows),
                "requests":sum(s["http_requests"] for s in rows)})
        # Separate transition scenarios: actual pointer movement, not synthetic DOM events.
        for mode in ("baseline","hoverAdaptive","productionAdaptive","productionOff"):
            for scenario in ("rapid_direct","rapid_network","inflight_leave","inflight_switch"):
                for trial in range(TRIALS):
                    base=f"http://127.0.0.1:{server.server_port}"
                    key=f"switch-{mode}-{scenario}-{trial}"
                    first_image="/original.jpg?trial="+key+"-a"
                    second_image="/original.jpg?trial="+key+"-b"
                    slow=scenario.startswith("inflight")
                    network=scenario!="rapid_direct"
                    resolver_path="/ci-resolve?trial="+("switch-slow-" if slow else "")+key+"-a"
                    if slow: first_image="/original.jpg?trial=switch-slow-"+key+"-a"
                    driver.get(base+"/index.html")
                    away=driver.find_element(By.ID,"away")
                    warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                    first=driver.find_element(By.CSS_SELECTOR,"#target img")
                    second=driver.find_element(By.CSS_SELECTOR,"#second img")
                    driver.execute_script("arguments[0].parentNode.href=arguments[1];arguments[2].parentNode.href=arguments[3]",first,base+(resolver_path if network else first_image),second,base+second_image)
                    ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                    wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                    ActionChains(driver,duration=0).move_to_element(away).perform()
                    time.sleep(.5)
                    driver.execute_script("""document.documentElement.setAttribute('data-ci-hover-mode',arguments[0]);
                    document.documentElement.setAttribute('data-ci-hover-override','false');
                    document.documentElement.setAttribute('data-ci-hover-delay','300');
                    document.dispatchEvent(new Event('ci-hover-mode'));""",mode)
                    wait.until(lambda d:d.execute_script("return document.documentElement.getAttribute('data-ci-hover-ready')") == mode+":false")
                    driver.execute_script("""
                    const a=arguments[0],b=arguments[1],aURL=arguments[2],bURL=arguments[3];
                    window.ciSwitch={enteredA:null,enteredB:null,leftA:null,seenA:[],seenB:[],other:0};
                    a.addEventListener("pointerenter",()=>{window.ciSwitch.enteredA=performance.now()},{once:true});
                    b.addEventListener("pointerenter",()=>{window.ciSwitch.enteredB=performance.now()},{once:true});
                    const away=document.getElementById("away");
                    document.addEventListener("pointermove",e=>{
                        const t=window.ciSwitch,r=away.getBoundingClientRect(),rb=b.getBoundingClientRect();
                        const inside=q=>e.clientX>=q.left&&e.clientX<q.right&&e.clientY>=q.top&&e.clientY<q.bottom;
                        if(t.enteredA!==null&&t.leftA===null&&(inside(r)||inside(rb)))t.leftA=performance.now();
                    },true);
                    function poll(){
                        const t=window.ciSwitch,now=performance.now();
                        if(t.enteredA!==null){
                            for(const img of document.images){
                                const r=img.getBoundingClientRect();
                                if(img.naturalWidth!==1200||img.naturalHeight!==800||!r.width||!r.height||!img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
                                if(img.currentSrc===aURL)t.seenA.push(now);
                                else if(img.currentSrc===bURL)t.seenB.push(now);
                                else t.other++;
                            }
                        }
                        requestAnimationFrame(poll);
                    }
                    requestAnimationFrame(poll);
                    """,first,second,base+first_image,base+second_image)
                    # For in-flight scenarios wait for the server to actually receive A.
                    # The 700ms response delay leaves time to move before completion.
                    if slow:
                        ActionChains(driver,duration=0).move_to_element(first).perform()
                        def started(_):
                            with lock: return counts[resolver_path]>0
                        WebDriverWait(driver,3,poll_frequency=.02).until(started)
                        with lock: before=counts[resolver_path]
                        ActionChains(driver,duration=0).move_to_element(away if scenario=="inflight_leave" else second).perform()
                    else:
                        before=0
                        ActionChains(driver,duration=0).move_to_element(first).pause(.1).move_to_element(second).perform()
                    time.sleep(1.15)
                    obs=driver.execute_script("return window.ciSwitch")
                    with lock:
                        a_requests=counts[first_image]
                        b_requests=counts[second_image]
                        resolver_requests=counts[resolver_path]
                    sample={"mode":mode,"scenario":scenario,"trial":trial,"a_dwell_ms":obs["leftA"]-obs["enteredA"] if obs["leftA"] is not None and obs["enteredA"] is not None else None,
                        "resolver_started_before_departure":before>0,"resolver_requests":resolver_requests,
                        "a_image_requests":a_requests,"b_image_requests":b_requests,
                        "a_visible":bool(obs["seenA"]),"b_visible":bool(obs["seenB"]),"other_visible_frames":obs["other"],
                        "b_latency_ms":obs["seenB"][0]-obs["enteredB"] if obs["seenB"] and obs["enteredB"] is not None else None}
                    report["switch_samples"].append(sample)
                    print("Switch qualification:",json.dumps(sample),flush=True)
                    assert sample["a_dwell_ms"] is not None,sample
                    assert not sample["a_visible"] and obs["other"]==0,sample
                    if slow:
                        assert before>0 and sample["a_dwell_ms"]<850,sample
                    else:
                        assert sample["a_dwell_ms"]<220 and resolver_requests==0 and a_requests==0,sample
                    if scenario=="inflight_leave":
                        assert not sample["b_visible"] and b_requests==0,sample
                    else:
                        assert obs["enteredB"] is not None and sample["b_visible"] and b_requests>0,sample
                    ActionChains(driver,duration=0).move_to_element(away).perform()
        # Switch from an already visible preview, including an active hide transition.
        for mode in ("baseline","hoverAdaptive","productionAdaptive","productionOff"):
            for wait_hide in (False,True):
                for trial in range(TRIALS):
                    base=f"http://127.0.0.1:{server.server_port}"
                    key=f"transition-{mode}-{wait_hide}-{trial}"
                    a_path="/original.jpg?trial="+key+"-a"
                    b_path="/original.jpg?trial="+key+"-b"
                    driver.get(base+"/index.html")
                    away=driver.find_element(By.ID,"away")
                    warm=driver.find_element(By.CSS_SELECTOR,"#warm img")
                    first=driver.find_element(By.CSS_SELECTOR,"#target img")
                    second=driver.find_element(By.CSS_SELECTOR,"#second img")
                    driver.execute_script("arguments[0].parentNode.href=arguments[1];arguments[2].parentNode.href=arguments[3]",first,base+a_path,second,base+b_path)
                    ActionChains(driver,duration=0).move_to_element(away).move_to_element(warm).perform()
                    wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))"))
                    ActionChains(driver,duration=0).move_to_element(away).perform()
                    time.sleep(.5)
                    driver.execute_script("""document.documentElement.setAttribute('data-ci-hover-mode',arguments[0]);
                    document.documentElement.setAttribute('data-ci-hover-override','false');
                    document.documentElement.setAttribute('data-ci-hover-delay','300');
                    document.documentElement.setAttribute('data-ci-wait-hide',String(arguments[1]));
                    document.dispatchEvent(new Event('ci-hover-mode'));""",mode,wait_hide)
                    wait.until(lambda d:d.execute_script("return document.documentElement.getAttribute('data-ci-hover-ready')")==mode+":false")
                    ActionChains(driver,duration=0).move_to_element(first).perform()
                    wait.until(lambda d:d.execute_script("""return Array.from(document.images).some(i=>i.currentSrc===arguments[0]&&i.naturalWidth===1200&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))""",base+a_path))
                    # Keep the initial preview visible long enough for its opening animation.
                    time.sleep(.2)
                    driver.execute_script("""
                    const b=arguments[0],aURL=arguments[1],bURL=arguments[2];
                    window.ciTransition={enter:null,visible:null,oldAfterNew:0,other:0};
                    // The visible popup can intercept element-level events; use coordinates.
                    document.addEventListener("pointermove",e=>{
                        const t=window.ciTransition,r=b.getBoundingClientRect();
                        if(t.enter===null&&e.clientX>=r.left&&e.clientX<r.right&&e.clientY>=r.top&&e.clientY<r.bottom)t.enter=performance.now();
                    },true);
                    function poll(){
                        const t=window.ciTransition;
                        if(t.enter!==null){
                            for(const img of document.images){
                                const r=img.getBoundingClientRect();
                                if(img.naturalWidth!==1200||img.naturalHeight!==800||!r.width||!r.height||!img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
                                if(img.currentSrc===bURL){if(t.visible===null)t.visible=performance.now();}
                                else if(img.currentSrc===aURL){if(t.visible!==null)t.oldAfterNew++;}
                                else t.other++;
                            }
                        }
                        requestAnimationFrame(poll);
                    }
                    requestAnimationFrame(poll);
                    """,second,base+a_path,base+b_path)
                    # A short neutral gap starts hiding A before entering B.
                    ActionChains(driver,duration=0).move_to_element(away).pause(.025).move_to_element(second).perform()
                    time.sleep(1.1)
                    obs=driver.execute_script("return window.ciTransition")
                    with lock: a_requests=counts[a_path]; b_requests=counts[b_path]
                    sample={"mode":mode,"wait_hide":wait_hide,"trial":trial,
                        "b_latency_ms":obs["visible"]-obs["enter"] if obs["visible"] is not None and obs["enter"] is not None else None,
                        "old_after_new_frames":obs["oldAfterNew"],"other_visible_frames":obs["other"],
                        "a_requests":a_requests,"b_requests":b_requests}
                    report["transition_samples"].append(sample)
                    print("Transition qualification:",json.dumps(sample),flush=True)
                    assert sample["b_latency_ms"] is not None and b_requests>0,sample
                    assert obs["oldAfterNew"]==0 and obs["other"]==0,sample
                    ActionChains(driver,duration=0).move_to_element(away).perform()
        for wait_hide in (False,True):
            medians={mode:statistics.median(s["b_latency_ms"] for s in report["transition_samples"] if s["mode"]==mode and s["wait_hide"]==wait_hide) for mode in ("baseline","hoverAdaptive","productionAdaptive","productionOff")}
            assert medians["productionAdaptive"]-medians["productionOff"]<=100,medians
            print("Transition latency guard:",json.dumps({"wait_hide":wait_hide,**medians}),flush=True)
            assert medians["hoverAdaptive"]-medians["baseline"]<=100,medians
        # Compare like-for-like network hover medians on the same runner.
        baseline=next(g for g in report["groups"] if g["network"] and g["mode"]=="baseline" and g["dwell_ms"]==850)
        adaptive=next(g for g in report["groups"] if g["network"] and g["mode"]=="hoverAdaptive" and g["dwell_ms"]==850)
        delta=adaptive["median_latency_ms"]-baseline["median_latency_ms"]
        report["network_latency_guard"]={"baseline_ms":baseline["median_latency_ms"],
            "adaptive_ms":adaptive["median_latency_ms"],"delta_ms":delta,"max_regression_ms":100}
        print("Network latency guard:",json.dumps(report["network_latency_guard"]),flush=True)
        assert delta<=100,report["network_latency_guard"]
        def median_for(mode,network,motion=False):
            return next(g["median_latency_ms"] for g in report["groups"] if g["mode"]==mode and g["network"]==network and g["motion"]==motion and g["dwell_ms"]==850)
        prod_direct=median_for("productionAdaptive",False)
        off_direct=median_for("productionOff",False)
        prod_network=median_for("productionAdaptive",True)
        off_network=median_for("productionOff",True)
        report["production_guard"]={"direct_on_ms":prod_direct,"direct_off_ms":off_direct,"network_on_ms":prod_network,"network_off_ms":off_network}
        print("Production hover guard:",json.dumps(report["production_guard"]),flush=True)
        assert prod_network-off_network<=100,report["production_guard"]
        assert off_direct-prod_direct>=20,report["production_guard"]
        report["status"]="passed"
        print("Hover benchmark:",json.dumps(report["groups"]),flush=True)
except Exception as e:
    report["error"]=repr(e)
    raise
finally:
    out.write_text(json.dumps(report,indent=2))
    if driver: driver.quit()
    if server: server.shutdown();server.server_close()
