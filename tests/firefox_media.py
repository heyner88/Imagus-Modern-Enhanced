"""Additional Firefox integration checks using synthetic media on loopback."""
import functools
import http.server
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import tempfile
import threading
import time
import traceback
import zipfile

import imageio_ffmpeg
from PIL import Image
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

out = Path("firefox-results")
out.mkdir(exist_ok=True)
report = {"commit": os.getenv("GITHUB_SHA"), "cases": {}}


def package(xpi, native=False):
    # Only the disposable test XPI grants downloads and supplies loopback rules.
    manifest = json.loads(Path("manifest.json").read_text())
    manifest["optional_permissions"].remove("downloads")
    manifest["permissions"].append("downloads")
    report["version"] = manifest["version"]
    rules = {
        "LocalFormat": {"link": r"^127\.0\.0\.1:\d+/sample\.(?:avif|bmp)$", "url": ":''",
                        "res": ":\nreturn $[0]"},
        "LocalAlbum": {"link": r"^(127\.0\.0\.1:\d+/album)$", "url": "http://$1",
                       "res": ":\nreturn [[location.origin+'/first.png','One'],[location.origin+'/second.png','Two']]"},
        "LocalVideo": {"link": r"^127\.0\.0\.1:\d+/clip\.webm$", "url": ":''",
                       "res": ":\nreturn location.origin+'/clip.webm'"},
    }
    with zipfile.ZipFile(xpi, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("sieve.jsn", json.dumps({**rules, **json.loads(Path("sieve.jsn").read_text())}))
        for folder in ["_locales", "includes", "js", "css"]:
            for file in Path(folder).rglob("*"):
                if file.is_file():
                    archive.write(file)
        for pattern in ["*.html", "*.png", "*.jsn", "info.json"]:
            for file in Path(".").glob(pattern):
                if native and file.name == "defaults.jsn":
                    defaults = json.loads(file.read_text())
                    defaults["hz"]["downloadTemplate"] = ""
                    archive.writestr(file.name, json.dumps(defaults))
                elif file.name != "sieve.jsn":
                    archive.write(file)


def fixtures(site):
    (site / "album").write_text("Local gallery")
    for extension in ["avif", "bmp"]:
        filename = "sample." + extension
        Image.new("RGB", (800, 600), "green").save(site / filename)
        (site / (extension + ".html")).write_text(
            '<a style="display:block;width:100px;height:80px" href="/' + filename + '">Format</a>')
    for name, color in [("first", "blue"), ("second", "orange")]:
        Image.new("RGB", (800, 600), color).save(site / (name + ".png"))
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi",
                    "-i", "testsrc2=size=480x320:rate=15", "-t", "8", "-c:v", "libvpx",
                    "-an", str(site / "clip.webm")], check=True)
    for name, target in [("video", "clip.webm"), ("gallery", "album"), ("image", "first.png")]:
        (site / (name + ".html")).write_text(
            '<body style="padding:100px"><a style="display:block;width:90px;height:60px;'
            'background:lightblue" href="/' + target + '">' + name + '</a>'
            '<button style="position:fixed;bottom:20px;left:20px">Away</button></body>')


def hover(page):
    driver.get(base + "/" + page + ".html")
    time.sleep(0.5)
    move("a")


def move(selector):
    ActionChains(driver).move_to_element(driver.find_element(By.CSS_SELECTOR, selector)).perform()


def visible(name):
    return driver.execute_script("""
        return [...document.images].some(i => i.src.endsWith('/'+arguments[0]+'.png') &&
          i.naturalWidth===800 && i.getBoundingClientRect().width>100 &&
          i.checkVisibility({opacityProperty:true,visibilityProperty:true}));
    """, name)


def video(data):
    hover("video")
    def position(browser):
        return browser.execute_script("""
            const v=document.querySelector('video[src*="clip.webm"]');
            return v && v.videoWidth===480 && !v.paused && v.getBoundingClientRect().width>100
              ? v.currentTime : 0;
        """)
    start = wait.until(position, "WebM did not start")
    wait.until(lambda d: position(d) > start + 0.3, "WebM stalled")
    data["position_seconds"] = position(driver)
    driver.save_screenshot(str(out / "playing.png"))
    move("button")
    wait.until_not(position, "Video remained visible and playing")


def gallery(data):
    hover("gallery")
    data["frames"] = []
    for key, name in [(None, "first"), (Keys.ARROW_RIGHT, "second"), (Keys.ARROW_LEFT, "first")]:
        if key:
            # Let the initial animation finish before navigating.
            time.sleep(0.6)
            print("Gallery before key:", driver.execute_script("return document.body.parentNode.innerText.slice(-250)"), flush=True)
            ActionChains(driver).send_keys(key).perform()
        wait.until(lambda d: visible(name), "Expected slide " + name)
        data["frames"].append(name)
        driver.save_screenshot(str(out / ("slide-" + name + ".png")))


def performance(data):
    driver.get(base + "/image.html")
    time.sleep(0.5)
    samples = data["hover_ms"] = []
    for _ in range(8):
        start = time.monotonic()
        move("a")
        wait.until(lambda d: visible("first"), "Image did not open")
        samples.append(round((time.monotonic() - start) * 1000))
        move("button")
        wait.until_not(lambda d: visible("first"), "Image remained open")
    data["median_ms"] = statistics.median(samples)
    data["max_ms"] = max(samples)


def formats(data):
    data["verified"] = []
    for extension in ["avif", "bmp"]:
        filename = "sample." + extension
        hover(extension)
        wait.until(lambda d: d.execute_script("""
            return [...document.images].some(i => i.src.endsWith(arguments[0]) &&
                i.naturalWidth === 800 && i.getBoundingClientRect().width > 100);
        """, filename), "No preview for " + filename)
        ActionChains(driver).key_down(Keys.CONTROL).send_keys("s").key_up(Keys.CONTROL).perform()
        target = downloads / filename
        wait.until(lambda d: target.exists() and target.read_bytes() == (site / filename).read_bytes(),
                   "Missing, misnamed or incomplete " + filename)
        data["verified"].append(filename)


def download(data):
    hover("image")
    wait.until(lambda d: visible("first"), "Missing preview")
    ActionChains(driver).key_down(Keys.CONTROL).send_keys("s").key_up(Keys.CONTROL).perform()
    expected = (site / "first.png").read_bytes()
    saved = wait.until(lambda d: next((f for f in downloads.iterdir() if f.is_file()
                       and not f.name.endswith(".part") and f.read_bytes() == expected), None),
                       "No complete download with matching PNG bytes")
    data.update(filename=saved.name, bytes=len(expected), extension_matches=saved.suffix.lower()==".png")
    assert saved.name == "first.png", "PNG saved as " + saved.name
    # Send more requests than the default start limit without waiting between saves.
    keys = ActionChains(driver).key_down(Keys.CONTROL)
    for _ in range(6):
        keys.send_keys("s")
    keys.key_up(Keys.CONTROL).perform()
    def complete_images():
        return [p for p in downloads.glob("*.png") if p.read_bytes() == expected]
    wait.until(lambda d: len(complete_images()) == 7, "Incomplete burst of six saves")
    data["burst_saved"] = len(complete_images()) - 1
    assert not driver.find_elements(By.CSS_SELECTOR, '[role="alert"]'), "False start error"


with tempfile.TemporaryDirectory() as tmp:
    site, downloads = Path(tmp)/"site", Path(tmp)/"downloads"
    site.mkdir()
    downloads.mkdir()
    fixtures(site)
    xpi = Path(tmp)/"media.xpi"
    package(xpi)
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
    options.set_preference("browser.download.folderList", 2)
    options.set_preference("browser.download.dir", str(downloads))
    options.set_preference("browser.download.useDownloadDir", True)
    options.set_preference("media.autoplay.default", 0)
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        base = "http://127.0.0.1:" + str(server.server_port)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with webdriver.Firefox(options=options, service=webdriver.FirefoxService(
                executable_path=shutil.which("geckodriver"))) as driver:
            report["firefox"] = driver.capabilities["browserVersion"]
            driver.set_window_size(1280, 900)
            driver.install_addon(str(xpi), temporary=True)
            wait = WebDriverWait(driver, 8, poll_frequency=0.05)
            time.sleep(2)
            for test in [video, gallery, performance, download, formats]:
                name = test.__name__
                data = report["cases"][name] = {"passed": False}
                try:
                    test(data)
                    data["passed"] = True
                except Exception:
                    traceback.print_exc()
                    driver.save_screenshot(str(out / (name + "-failure.png")))
                    (out / (name + "-failure.html")).write_text(driver.page_source)
                print(name, data, flush=True)
                (out / "media.json").write_text(json.dumps(report, indent=2))
        # Exercise Firefox naming without a template in a clean profile.
        package(xpi, native=True)
        (site / "other.txt").write_text("independent download")
        (site / "native.html").write_text(
            '<a href="/second.png" style="display:block;width:100px;height:80px">Image</a>'
            '<a id="other" href="/other.txt" download>Other</a>')
        with webdriver.Firefox(options=options, service=webdriver.FirefoxService(
                executable_path=shutil.which("geckodriver"))) as driver:
            driver.install_addon(str(xpi), temporary=True)
            wait = WebDriverWait(driver, 10)
            time.sleep(2)
            hover("native")
            wait.until(lambda d: visible("second"))
            ActionChains(driver).key_down(Keys.CONTROL).send_keys("s").key_up(Keys.CONTROL).perform()
            driver.execute_script("document.getElementById('other').click()")
            for filename in ["second.png", "other.txt"]:
                target = downloads / filename
                wait.until(lambda d: target.exists() and target.read_bytes() == (site / filename).read_bytes(),
                           "Missing or changed download: " + filename)
            print("PASS: native image and independent text download", flush=True)
        server.shutdown()
if not all(case["passed"] for case in report["cases"].values()):
    raise SystemExit(1)
