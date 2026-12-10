"""Qualification-only extension page; production manifest remains unchanged."""
import pathlib
import sys
import tempfile
import zipfile
from selenium import webdriver
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

with tempfile.TemporaryDirectory() as tmp:
    xpi = pathlib.Path(tmp) / "qualification.xpi"
    with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(xpi, "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            target.writestr(item, source.read(item))
        target.writestr("videojs-qualification.html", """<!doctype html>
<meta charset="utf-8"><title>Managed player qualification</title>
<link rel="stylesheet" href="vendor/videojs/video-js.min.css">
<div id="host"></div><div id="card"></div>
<script src="vendor/videojs/video.min.js"></script>
<script src="includes/managed-video.js"></script>""")
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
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
    finally:
        driver.quit()
