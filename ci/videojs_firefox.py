"""Qualification-only extension page; production manifest remains unchanged."""
import json
import functools
import http.server
import subprocess
import threading
import pathlib
import sys
import tempfile
import zipfile
from selenium import webdriver
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By

with tempfile.TemporaryDirectory() as tmp:
    media = pathlib.Path(tmp) / "media"
    media.mkdir()
    for protocol in ("hls", "dash"):
        folder = media / protocol
        folder.mkdir()
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
               "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25",
               "-t", "20", "-c:v", "libx264", "-pix_fmt", "yuv420p",
               "-g", "50", "-keyint_min", "50", "-sc_threshold", "0", "-an"]
        if protocol == "hls":
            cmd += ["-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod",
                    "-hls_segment_type", "fmp4", "-hls_segment_filename", str(folder / "segment%03d.m4s"), str(folder / "video.m3u8")]
        else:
            cmd += ["-f", "dash", "-seg_duration", "2", str(folder / "video.mpd")]
        subprocess.run(cmd, check=True)
    # Extensionless aliases retain the original relative segment locations.
    for protocol, suffix in (("hls","m3u8"),("dash","mpd")):
        folder=media / protocol
        (folder / "stream").write_bytes((folder / ("video."+suffix)).read_bytes())
    (media / "hover.html").write_text("""<!doctype html><body style="padding:50px">
<a id="hls" href="hls/video.m3u8">HLS fixture</a><br><br>
<a id="dash" href="dash/video.mpd">DASH fixture</a><br><br>
<a id="hint-hls" href="hls/stream?signature=a%2Fb">Marked HLS</a><br><br>
<a id="hint-dash" href="dash/stream?signature=a%2Fb">Marked DASH</a>
<br><br><a id="community" href="community-stream">Community DASH</a>
<div id="away" style="position:fixed;bottom:10px;right:10px">Away</div></body>""")
    class Handler(http.server.SimpleHTTPRequestHandler):
        def end_headers(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            super().end_headers()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(media)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    xpi = pathlib.Path(tmp) / "qualification.xpi"
    with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(xpi, "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            if item.filename == "manifest.json":
                manifest = json.loads(source.read(item))
                # Qualification-only: allow locally generated media workers, not remote scripts.
                manifest["content_security_policy"] = "script-src 'self'; object-src 'self'; worker-src 'self' blob:; media-src 'self' blob: http://127.0.0.1:*"
                target.writestr(item, json.dumps(manifest))
            else:
                target.writestr(item, source.read(item))
        target.writestr("videojs-qualification.html", """<!doctype html>
<meta charset="utf-8"><title>Managed player qualification</title>
<link rel="stylesheet" href="vendor/videojs/video-js.min.css">
<div id="host" style="width:320px;height:180px"></div><div id="card" style="width:320px;height:180px"></div>
<script src="vendor/videojs/video.min.js"></script>
<script src="includes/managed-video.js"></script>""")
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
    options.set_preference("media.autoplay.default", 0)
    options.set_preference("media.autoplay.blocking_policy", 0)
    driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
    try:
        addon = driver.install_addon(str(xpi), temporary=True)
        driver.set_context("chrome")
        try:
            uuid = driver.execute_script('return JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids"))[arguments[0]];', addon)
        finally:
            driver.set_context("content")
        assert uuid
        driver.get(f"moz-extension://{uuid}/videojs-qualification.html")
        WebDriverWait(driver, 15).until(lambda d: d.execute_script("return typeof videojs === 'function' && !!window.ImagusManagedVideo"))
        result = driver.execute_script("""
            const host=document.getElementById('host'),card=document.getElementById('card');
            // Construct real player without issuing a remote media request.
            const video=document.createElement('video');
            video.className='video-js';host.appendChild(video);
            const p=videojs(video,{controls:true,autoplay:false,preload:'none'});
            const element=p.el();
            const controls=!!element.querySelector('.vjs-control-bar');
            const css=Array.from(document.styleSheets).some(s=>s.href&&s.href.endsWith('video-js.min.css'));
            card.appendChild(element);
            const moved=element.parentNode===card;
            p.dispose();
            return {version:videojs.VERSION,controls,css,moved,disposed:p.isDisposed(),removed:!element.isConnected,
                hls:ImagusManagedVideo.sourceDescriptor('https://example.invalid/live.m3u8').type,
                dash:ImagusManagedVideo.sourceDescriptor('https://example.invalid/video.mpd').type};
        """)
        assert result == dict(version="8.24.1", controls=True, css=True, moved=True, disposed=True, removed=True,
                              hls="application/x-mpegURL", dash="application/dash+xml"), result
        print("PASS: local Video.js loads under extension CSP; real player controls, relocation and disposal", result)
        bridge = driver.execute_script("""
            const api=ImagusManagedVideo, route='imagus://extension';
            const svg='//data:image/svg+xml,<svg></svg>';
            const url='https://v.redd.it/example/DASHPlaylist.mpd?token=a%2Fb';
            const parse=(tag)=>api.communitySource(route,[svg,tag],document);
            const supported=parse('<imagus-extension type="videojs" url="'+url+'"></imagus-extension>Caption');
            return {supported:supported&&supported.src===url&&supported.caption==='Caption',
                sidebar:parse('<imagus-extension type="sidebar"></imagus-extension>')===null,
                banner:parse('<imagus-extension type="banner" url="'+url+'"></imagus-extension>')===null,
                blob:parse('<imagus-extension type="videojs" url="blob:https://example.com/a.mpd"></imagus-extension>')===null,
                custom:parse('<imagus-extension type="videojs" url="'+url+'" custom-style="color:red"></imagus-extension>')===null,
                extra:parse('<imagus-extension type="videojs" url="'+url+'"></imagus-extension><imagus-extension type="sidebar"></imagus-extension>')===null,
                gallery:api.communitySource(route,[[svg,'caption'],[svg,'caption']],document)===null};
        """)
        assert all(bridge.values()), bridge
        print("PASS: community stream metadata acceptance and legacy exclusions",bridge,flush=True)
        for protocol, suffix in (("hls", "m3u8"), ("dash", "mpd")):
            url = f"http://127.0.0.1:{server.server_port}/{protocol}/video.{suffix}"
            driver.execute_script("""
                window.playFailure=null;
                window.policyViolations=[];
                document.addEventListener("securitypolicyviolation", e=>window.policyViolations.push({directive:e.effectiveDirective,blocked:e.blockedURI}));
                videojs.log.level("debug");
                window.fixture = ImagusManagedVideo.create(document.getElementById('host'), arguments[0], {volume:0});
                if (!fixture) throw Error('Managed adapter failed to create player');
                fixture.player.muted(true);
                fixture.player.ready(()=>fixture.player.play().catch(e=>window.playFailure=String(e)));
            """, url)
            wait = WebDriverWait(driver, 30)
            try:
                wait.until(lambda d: d.execute_script("""
                    const p=fixture.player;
                    if(p.error()) throw Error(JSON.stringify(p.error()));
                    return p.currentTime()>0.5 && p.videoWidth()>0 && !p.paused();
                """))
            except TimeoutException:
                print("Streaming startup state:", driver.execute_script("""
                    const p=fixture.player,v=fixture.element.querySelector('video');
                    return {time:p.currentTime(),width:p.videoWidth(),paused:p.paused(),
                        ready:p.readyState(),network:p.networkState(),error:p.error(),
                        playFailure:window.playFailure,source:p.currentSource(),
                        nativeError:v&&v.error&&v.error.message,
                        h264:MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"'),
                        buffered:p.bufferedEnd(),policyViolations:window.policyViolations,logs:videojs.log.history().slice(-20).map(a=>Array.from(a,String))};
                """), flush=True)
                raise
            before = driver.execute_script("""
                const p=fixture.player, t=p.currentTime();
                window.originalPlayer=p;
                if(!fixture.moveTo(document.getElementById('card'))) throw Error('Move failed');
                return t;
            """)
            wait.until(lambda d: d.execute_script("""
                const p=fixture.player;
                if(p.error()) throw Error(JSON.stringify(p.error()));
                return p===originalPlayer && !p.paused() && p.currentTime()>arguments[0]+0.7;
            """, before))
            result = driver.execute_script("""
                const f=fixture,p=f.player,element=f.element;
                const state={same:p===originalPlayer,inside:element.parentNode===document.getElementById('card'),width:p.videoWidth()};
                f.dispose();f.dispose();
                return {...state,disposed:p.isDisposed(),removed:!element.isConnected};
            """)
            assert result["same"] and result["inside"] and result["width"]>0 and result["disposed"] and result["removed"], result
            print("PASS: active", protocol, "stream decoding, relocation and disposal", result)
        # Use the real background preferences path and actual content-script hover.
        driver.get(f"moz-extension://{uuid}/options.html#settings")
        WebDriverWait(driver, 25).until(lambda d: d.execute_script("return typeof cfg !== 'undefined' && cfg && cfg.hz"))
        driver.set_script_timeout(30)
        saved = driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            (async()=>{
                const data=await browser.storage.local.get(['hz']);
                const hz=JSON.parse(data.hz);
                Object.assign(hz,{delay:100,popupLayout:'gallery',mediaVolume:0});
                const sieve={
                    CI_Stream:{link:"(127[.]0[.]0[.]1:[0-9]+/(?:hls|dash)/video[.](?:m3u8|mpd))$",to:"$1"},
                    CI_HlsHint:{link:"(127[.]0[.]0[.]1:[0-9]+/hls/stream[?][^#]+)$",to:"$1#m3u8"},
                    CI_DashHint:{link:"(127[.]0[.]0[.]1:[0-9]+/dash/stream[?][^#]+)$",to:"$1#mpd"},
                    CI_Community:{link:"127[.]0[.]0[.]1:[0-9]+/community-stream$",loop:1,url:"data:,$0",
                        res:":\\nthis.TRG.IMGS_ext_data=['//data:image/svg+xml,<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"1280\\" height=\\"720\\"></svg>', '<imagus-extension type=\\"videojs\\" url=\\"'+location.origin+'/dash/video.mpd\\"></imagus-extension>Community fixture'];return 'imagus://extension';"},
                    "[Extension]":{link:"^imagus://extension",url:"data:,$0",res:":\\nthrow Error('Legacy player must not run for supported streaming fixture');"}
                };
                browser.runtime.sendMessage({cmd:'savePrefs',prefs:{hz,sieve}}).catch(()=>{});
                for(let i=0;i<100;i++){
                    const current=await browser.storage.local.get(['sieve','hz']);
                    if(JSON.parse(current.sieve).CI_Stream && JSON.parse(current.hz).mediaVolume===0)return true;
                    await new Promise(r=>setTimeout(r,100));
                }
                return false;
            })().then(done,()=>done(false));
        """)
        assert saved, "Streaming fixture sieve was not saved"
        driver.get(f"http://127.0.0.1:{server.server_port}/hover.html")
        wait = WebDriverWait(driver, 35)
        for protocol in ("hls", "dash", "hint-hls", "hint-dash", "community"):
            driver.execute_script("""
                window.hoverPolicyViolations=[];
                document.addEventListener('securitypolicyviolation',e=>window.hoverPolicyViolations.push({directive:e.effectiveDirective,blocked:e.blockedURI}));
            """)
            ActionChains(driver).move_to_element(driver.find_element(By.ID, protocol)).perform()
            try:
                frame = wait.until(lambda d: d.find_element(By.CSS_SELECTOR, '.imagus-managed-video iframe'))
                driver.switch_to.frame(frame)
                try:
                    wait.until(lambda d: d.execute_script("""
                        const v=document.querySelector('video');
                        return !!(v&&v.videoWidth>0&&v.currentTime>0.5);
                    """))
                except TimeoutException:
                    print("Frame startup state:",driver.execute_script("""
                        const v=document.querySelector('video');
                        return {video:v&&{src:v.currentSrc,ready:v.readyState,network:v.networkState,
                            time:v.currentTime,width:v.videoWidth,paused:v.paused,error:v.error&&v.error.message},
                            logs:typeof videojs!=='undefined'&&videojs.log.history().slice(-15).map(a=>Array.from(a,String))};
                    """),flush=True)
                    raise
                finally:
                    driver.switch_to.default_content()
                wait.until(lambda d: d.execute_script("""
                    const shell=document.querySelector('.imagus-managed-video');
                    return !!(shell&&shell.checkVisibility()&&shell.getBoundingClientRect().width>100);
                """))
            except TimeoutException:
                print("Hover frame state:",driver.execute_script("""
                    const shell=document.querySelector('.imagus-managed-video');
                    return {shell:!!shell,visible:shell&&shell.checkVisibility(),policyViolations:window.hoverPolicyViolations};
                """),flush=True)
                raise
            # Real pointer travel from the source into the embedded controls.
            frame = driver.find_element(By.CSS_SELECTOR, '.imagus-managed-video iframe')
            ActionChains(driver).move_to_element(frame).perform()
            driver.switch_to.frame(frame)
            try:
                control=wait.until(lambda d: d.find_element(By.CSS_SELECTOR,'.vjs-play-control'))
                ActionChains(driver).move_to_element(control).click().perform()
                wait.until(lambda d: d.execute_script("return document.querySelector('video').paused"))
                ActionChains(driver).click(control).perform()
                wait.until(lambda d: d.execute_script("return !document.querySelector('video').paused"))
                print("PASS: pointer access and pause/resume",protocol,flush=True)
            finally:
                driver.switch_to.default_content()
            ActionChains(driver).move_to_element(driver.find_element(By.ID, "away")).perform()
            wait.until(lambda d: d.execute_script("return !document.querySelector('.imagus-managed-video')"))
            print("PASS: actual hover preview and disposal", protocol, flush=True)
    finally:
        driver.quit()
        server.shutdown()
        server.server_close()
