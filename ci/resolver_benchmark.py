"""Protocol benchmark, not a full hover or rendering benchmark.

A temporary fixture content script exercises actual background resolver
handlers with a deterministic JS rule and real same-origin HTTP requests.
Both archives receive identical test-only fixtures. No shipping code patched.
"""
import copy
import json
import pathlib
import statistics
import sys
import tempfile
import threading
import time
import zipfile
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from selenium import webdriver
from selenium.webdriver.support.ui import WebDriverWait

TRIALS=10
counts=Counter()
lock=threading.Lock()
report={"status":"failed","samples":[],"groups":[],"trials":TRIALS}
out=pathlib.Path(sys.argv[2])
out.parent.mkdir(parents=True,exist_ok=True)
driver=server=None

HARNESS=r"""
(async()=>{
 const send=msg=>browser.runtime.sendMessage(msg);
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const pool=typeof createResolverFetchPool==="function"?createResolverFetchPool():((req,start,complete)=>{start(complete);return true;});
 try {
   // Wait for initial rule compilation in the real event page.
   let ready=false;
   for(let i=0;i<50;i++){
     try {
       const h=await send({cmd:"hello",need_sieve:true});
       if(h && h.prefs && h.prefs.sieve && h.prefs.sieve.length===1){ready=true;break;}
     }catch(e){}
     await sleep(200);
   }
   if(!ready) throw Error("Fixture Sieve not ready");
   const samples=[];
   let seq=0;
   async function resolveOne(method,phase,i,url,slot=0){
         const id=seq++, start=performance.now();
         let reply=await send({cmd:"resolve",id,url,params:{rule:{id:0,req_res:true},length:1,0:url}});
         let fetched=false;
         if(reply && reply.cmd==="resolving"){
           const transport=reply;
           const payload=await new Promise(resolve=>{
             fetched=pool(transport,async finish=>{
               try{
                 const request=await fetch(transport.url,{method:transport.post_params?"POST":"GET",
                   headers:transport.post_params?{"Content-Type":"application/x-www-form-urlencoded"}:{},
                   body:transport.post_params||undefined,cache:"no-store"});
                 finish({header:request.headers.get("Content-Type"),txt:await request.text()});
               }catch(e){finish({error:String(e)});}
             },resolve);
           });
           if(payload.error) throw Error(payload.error);
           reply=await send({cmd:"resolve2",req_id:transport.req_id,resolve_id:id,url:transport.url,...payload});
         }
         if(!reply||reply.cmd!=="resolved"||reply.id!==id) throw Error("Unexpected resolver response: "+JSON.stringify(reply));
         const hit=reply.cache===true;
         // The sole fixture rule returns its response text. Reproduce the
         // normal content-side write protocol, including the legacy URL join.
         const media=hit?reply.m:reply.params._;
         if(media!==location.origin+"/original.jpg") throw Error("Incorrect resolved media: "+media);
         if(!hit){
           const write={cmd:"resolve_cache",url:typeof reply.cache_url==="string"?reply.cache_url:reply.params.url.join(""),
             rule_id:0,cache:JSON.stringify(media),cache_revision:reply.cache_revision};
           // Cache writes are fire-and-forget in production. A subsequent
           // acknowledged hello message acts as a processing barrier.
           send(write).catch(()=>{});
           const barrier=await send({cmd:"hello",need_sieve:false});
           if(!barrier||barrier.cmd!=="hello") throw Error("Cache write barrier failed");
         }

         const sample={method,phase,trial:i,slot,ms:performance.now()-start,hit,fetched};
         samples.push(sample);
         document.documentElement.dataset.resolverProgress=JSON.stringify(samples);
         return sample;
   }
   for(const method of ["GET","POST"]){
     for(let i=0;i<10;i++){
       const endpoint=location.origin+"/resolve?trial="+method+i;
       const url=endpoint+(method==="POST"?" :id="+i:"");
       for(const phase of ["first","repeat"]) await resolveOne(method,phase,i,url);
     }
     // Three simultaneous cold operations; all begin before any result can
     // be cached. Distinct endpoints are a negative control.
     for(const phase of ["concurrent_same","concurrent_distinct"]){
       for(let i=0;i<10;i++){
         await Promise.all(Array.from({length:3},(_,slot)=>{
           const endpoint=location.origin+"/resolve?trial="+method+"-"+phase+"-"+i+
             (phase==="concurrent_distinct"?"-"+slot:"");
           return resolveOne(method,phase,i,endpoint+(method==="POST"?" :id="+i:""),slot);
         }));
       }
     }
   }
   document.documentElement.dataset.resolverReport=JSON.stringify({ok:true,samples});
 } catch(e){document.documentElement.dataset.resolverReport=JSON.stringify({ok:false,error:String(e)});}
})();
"""

class Handler(BaseHTTPRequestHandler):
 def serve(self):
    if self.path.startswith("/resolve?"):
        with lock: counts[(self.command,self.path)]+=1
        if self.command=="POST": self.rfile.read(int(self.headers.get("Content-Length",0)))
        time.sleep(.12)
        body=f"http://127.0.0.1:{self.server.server_port}/original.jpg".encode()
        mime="text/plain"
    else:
        body=b"<!doctype html><title>Resolver fixture</title>"
        mime="text/html"
    self.send_response(200)
    self.send_header("Content-Type",mime)
    self.send_header("Cache-Control","no-store")
    self.send_header("Content-Length",str(len(body)))
    self.end_headers()
    self.wfile.write(body)
 do_GET=serve
 do_POST=serve

def prepare(source,dest):
 with zipfile.ZipFile(source) as original,zipfile.ZipFile(dest,"w") as target:
    source_code=original.read("includes/content.js").decode()
    for entry in original.infolist():
        data=original.read(entry.filename)
        if entry.filename=="manifest.json":
            m=json.loads(data)
            m["content_scripts"].append({"matches":["http://127.0.0.1/*"],"js":["ci-resolver-fixture.js"],"run_at":"document_idle"})
            data=json.dumps(m).encode()
        elif entry.filename=="sieve.jsn":
            data=json.dumps({"CI_Resolver":{"link":"fixture","res":":"+chr(10)+"return $._;"}}).encode()
        elif entry.filename=="defaults.jsn":
            p=json.loads(data)
            p["tls"]["sieveAutoUpdate"]=False
            data=json.dumps(p).encode()
        # ZipFile.writestr mutates ZipInfo offsets; never reuse the source entry.
        target.writestr(copy.copy(entry),data)
    # Use the actual production pooling helper when present. Stable has none.
    begin=source_code.find("function createResolverFetchPool()")
    helper=""
    if begin>=0:
        end=source_code.index("// End resolver fetch pool.",begin)
        helper=source_code[begin:end]
    target.writestr("ci-resolver-fixture.js",helper+"\n"+HARNESS)
    report["production_pool"]=bool(helper)

try:
 with tempfile.TemporaryDirectory() as tmp:
    xpi=pathlib.Path(tmp)/"fixture.xpi"
    prepare(sys.argv[1],xpi)
    server=ThreadingHTTPServer(("127.0.0.1",0),Handler)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    options=webdriver.FirefoxOptions()
    options.add_argument("-headless")
    driver=webdriver.Firefox(options=options)
    report["firefox_version"]=driver.capabilities.get("browserVersion")
    driver.install_addon(str(xpi),temporary=True)
    driver.get(f"http://127.0.0.1:{server.server_port}/")
    try:
        data=WebDriverWait(driver,90).until(lambda d:d.execute_script("return document.documentElement.dataset.resolverReport"))
    except Exception:
        partial=driver.execute_script("return document.documentElement.dataset.resolverProgress")
        report["samples"]=json.loads(partial) if partial else []
        print("Partial resolver samples:",json.dumps(report["samples"]),flush=True)
        raise
    payload=json.loads(data)
    assert payload["ok"],payload
    report["samples"]=payload["samples"]
    assert len(report["samples"])==16*TRIALS
    for method in ("GET","POST"):
        for phase in ("first","repeat","concurrent_same","concurrent_distinct"):
            rows=[s for s in report["samples"] if s["method"]==method and s["phase"]==phase]
            assert len(rows)==TRIALS*(3 if phase.startswith("concurrent") else 1)
            if phase in ("first","concurrent_distinct"): assert all(s["fetched"] and not s["hit"] for s in rows)
            if phase=="concurrent_same" and method=="GET" and report["production_pool"]:
                assert sum(s["fetched"] for s in rows)==TRIALS, rows
            if phase=="concurrent_same" and method=="POST":
                assert all(s["fetched"] for s in rows)
            if phase.startswith("concurrent"):
                assert all(sorted(s["slot"] for s in rows if s["trial"]==i)==[0,1,2] for i in range(TRIALS))
            report["groups"].append({"method":method,"phase":phase,"n":len(rows),
                "median_ms":statistics.median(s["ms"] for s in rows),
                "hits":sum(s["hit"] for s in rows),"requests":sum(s["fetched"] for s in rows)})
        actual=sum(n for (m,p),n in counts.items() if m==method)
        expected=sum(s["fetched"] for s in report["samples"] if s["method"]==method)
        assert actual==expected,(method,actual,expected)
    report["status"]="passed"
    print(json.dumps(report["groups"]),flush=True)
except Exception as e:
 report["error"]=repr(e)
 raise
finally:
 out.write_text(json.dumps(report,indent=2))
 if driver: driver.quit()
 if server: server.shutdown();server.server_close()
