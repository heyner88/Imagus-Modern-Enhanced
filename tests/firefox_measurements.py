"""Opt-in Firefox measurements. Run on an isolated Linux runner."""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import statistics
import tempfile
import threading
import time
import zipfile

from PIL import Image
import psutil
from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

out = Path("measurements")
out.mkdir(exist_ok=True)
report = {"commit": os.getenv("GITHUB_SHA")}


def record(key, value):
    report[key] = value
    print("RESULT", key, json.dumps(value), flush=True)
    (out / "results.json").write_text(json.dumps(report, indent=2))


def package(path, grant):
    manifest = json.loads(Path("manifest.json").read_text())
    if grant:
        manifest["optional_permissions"].remove("downloads")
        manifest["permissions"].append("downloads")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        for folder in ["_locales", "includes", "js", "css"]:
            for file in Path(folder).rglob("*"):
                if not grant and file.as_posix() == "includes/content.js":
                    # Record only status, error code and size count in the disposable XPI.
                    marker = "this.onloadend = null;"
                    source = file.read_text()
                    assert source.count(marker) == 1
                    archive.writestr(file.as_posix(), source.replace(marker, marker + """
                        if (location.hostname === 'www.flickr.com') {
                            let info = {http:this.status};
                            try {
                                let payload = JSON.parse(this.responseText);
                                info.code = payload.code;
                                info.sizes = payload.sizes?.size?.length;
                            } catch (_) {}
                            document.documentElement.dataset.testResolver = JSON.stringify(info);
                        }
                    """))
                elif file.is_file():
                    archive.write(file)
        for pattern in ["*.html", "*.png", "*.jsn", "info.json"]:
            for file in Path(".").glob(pattern):
                archive.write(file)


def browser(tmp, grant):
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
    if grant:
        options.set_preference("browser.download.folderList", 2)
        options.set_preference("browser.download.dir", str(tmp / "downloads"))
        options.set_preference("browser.download.useDownloadDir", True)
    driver = webdriver.Firefox(options=options, service=webdriver.FirefoxService(
        executable_path=shutil.which("geckodriver")))
    driver.set_window_size(1280, 900)
    xpi = tmp / "extension.xpi"
    package(xpi, grant)
    driver.install_addon(str(xpi), temporary=True)
    time.sleep(2)
    return driver


class SlowDownloads(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        with self.server.lock:
            slow = self.path in self.server.delayed
            if slow:
                self.server.active += 1
                self.server.peak = max(self.server.peak, self.server.active)
        try:
            if slow:
                self.server.release.wait(20)
            super().do_GET()
        finally:
            if slow:
                with self.server.lock:
                    self.server.active -= 1


def measure(driver, name, action):
    root = psutil.Process(driver.capabilities["moz:processID"])
    samples, first, last = [], {}, {}
    stop = threading.Event()

    def sample():
        while True:
            total = 0
            for process in [root] + root.children(recursive=True):
                try:
                    cpu = process.cpu_times()
                    total += process.memory_full_info().pss
                    first.setdefault(process.pid, cpu.user + cpu.system)
                    last[process.pid] = cpu.user + cpu.system
                except psutil.NoSuchProcess:
                    continue
            samples.append(total / 1048576)
            if stop.wait(0.25):
                return

    thread = threading.Thread(target=sample)
    start = time.monotonic()
    thread.start()
    try:
        action()
    finally:
        stop.set()
        thread.join()
    elapsed = time.monotonic() - start
    assert len(samples) >= 5 and min(samples) > 0
    record(name, dict(seconds=round(elapsed, 2), samples=len(samples),
                      cpu_one_core_pct=round(100 * sum(last[p]-first[p] for p in last)/elapsed, 1),
                      median_pss_mib=round(statistics.median(samples), 1),
                      peak_pss_mib=round(max(samples), 1)))


def move(driver, element):
    ActionChains(driver).move_to_element(element).perform()


def local(driver, server, files, downloads):
    record("firefox", driver.capabilities["browserVersion"])
    driver.get("http://127.0.0.1:%s/" % server.server_port)
    links = driver.find_elements(By.TAG_NAME, "a")
    away = driver.find_element(By.TAG_NAME, "button")
    wait = WebDriverWait(driver, 6, poll_frequency=0.08)

    def visible(d):
        return d.execute_script("""
            return [...document.images].find(i => i.naturalWidth===1024 &&
              i.getBoundingClientRect().width>150 &&
              i.checkVisibility({opacityProperty:true,visibilityProperty:true}))?.src;
        """)

    def cycle(i, save=False):
        move(driver, links[i])
        wait.until(lambda d: visible(d) == links[i].get_attribute("href"))
        if save:
            with server.lock:
                server.delayed.add("/" + files[i].name)
            ActionChains(driver).key_down(Keys.CONTROL).send_keys("s").key_up(Keys.CONTROL).perform()
        move(driver, away)
        wait.until_not(visible)

    cycle(0)
    measure(driver, "idle", lambda: time.sleep(6))
    measure(driver, "twelve_hovers", lambda: [cycle(i % 6) for i in range(12)])
    measure(driver, "recovery", lambda: time.sleep(6))
    try:
        for i in range(6):
            cycle(i, True)
        time.sleep(1)
    finally:
        server.release.set()
    expected = {hashlib.sha256(f.read_bytes()).hexdigest(): f.name for f in files}
    deadline = time.monotonic() + 15
    while True:
        saved = {f.name: expected.get(hashlib.sha256(f.read_bytes()).hexdigest())
                 for f in downloads.iterdir() if not f.name.endswith(".part")}
        # Firefox creates empty destination files while .part data is in flight.
        if (len(saved) == 6 and set(saved.values()) == set(expected.values())
                and not any(downloads.glob("*.part"))) or time.monotonic() >= deadline:
            break
        time.sleep(0.25)
    record("downloads", dict(requested=6, peak_requests=server.peak, saved=saved))
    assert server.peak >= 2, "No overlapping HTTP requests observed"
    assert all(filename == source for filename, source in saved.items()), "Wrong file extension"
    assert len(saved) == 6 and set(saved.values()) == set(expected.values()), "Missing or corrupt file"


def live(driver, name, url):
    driver.set_page_load_timeout(25)
    data = {"url": url, "attempts": 0, "preview": False}
    try:
        driver.get(url)
        data["title"] = driver.title[:100]
        if name == "Flickr":
            time.sleep(3)
            driver.execute_script("window.scrollBy(0, 450)")
            time.sleep(2)
        targets = driver.execute_script("""
            const photos = [...document.querySelectorAll('a[href*="/photos/"]')]
              .filter(a => a.getBoundingClientRect().width>100 && a.getBoundingClientRect().height>80);
            if (photos.length) return photos.slice(0,3);
            return [...document.images].filter(i => i.width>=90 && i.height>=60 &&
              (i.naturalWidth>i.width*1.25 || i.closest('a[href]')) &&
              i.getBoundingClientRect().width>0).slice(0,3);
        """)
        data["targets"] = len(targets)
        for target in targets:
            driver.execute_script("arguments[0].scrollIntoView({block:'center'})", target)
            time.sleep(0.7)
            if name == "Flickr":
                data.setdefault("tiles", []).append(driver.execute_script("""
                    delete document.documentElement.dataset.testResolver;
                    const t=arguments[0], b=t.getBoundingClientRect();
                    const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
                    return {photo:/^\\/photos\\/[^/]+\\/\\d+/.test(t.pathname),
                      hit:hit?.closest("a")===t, width:b.width, height:b.height};
                """, target))
            before = driver.execute_script("return [...document.images].filter(i=>i.getBoundingClientRect().width>0)")
            data["attempts"] += 1
            data.setdefault("types", []).append(target.tag_name)
            move(driver, target)
            try:
                data["preview"] = WebDriverWait(driver, 6).until(lambda d: d.execute_script("""
                    const [old,t] = arguments;
                    return [...document.images].some(i => !old.includes(i) &&
                        i.naturalWidth>0 && i.getBoundingClientRect().width>t.getBoundingClientRect().width*1.1 &&
                        i.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
                        (getComputedStyle(i).position==='fixed' ||
                         getComputedStyle(i.parentElement).position==='fixed'));
                """, before, target))
                break
            except WebDriverException:
                continue
            finally:
                if name == "Flickr":
                    data["tiles"][-1].update(driver.execute_script("""
                        const images=[...document.images].filter(i =>
                            getComputedStyle(i.parentElement).position==='fixed' &&
                            getComputedStyle(i.parentElement).zIndex==='2147483647');
                        return {resolver:document.documentElement.dataset.testResolver,
                            rendered:images.map(i=>[i.naturalWidth, i.getBoundingClientRect().width])};
                    """))
    except WebDriverException as exc:
        data["error"] = type(exc).__name__
    record(name, data)
    driver.save_screenshot(str(out / (name + ".png")))
    if not data["preview"]:
        print("::warning::No verified preview on " + name)


with tempfile.TemporaryDirectory() as folder:
    tmp = Path(folder)
    site = tmp / "site"
    site.mkdir()
    (tmp / "downloads").mkdir()
    files = [site / ("image%d.png" % n) for n in range(6)]
    for n, file in enumerate(files):
        Image.new("RGB", (1024, 768), (30*n, 110, 200)).save(file)
    (site / "index.html").write_text('<body style="padding:80px">' + "".join(
        '<a style="display:inline-block;width:100px;height:80px;background:#def" href="/%s">%s</a>'
        % (file.name, file.name) for file in files) +
        '<button style="position:fixed;bottom:15px;left:15px">Away</button></body>')
    handler = functools.partial(SlowDownloads, directory=str(site))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        server.lock, server.release = threading.Lock(), threading.Event()
        server.delayed, server.active, server.peak = set(), 0, 0
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with browser(tmp, True) as driver:
                local(driver, server, files, tmp / "downloads")
        finally:
            server.shutdown()
            with browser(tmp, False) as driver:
                live(driver, "Wikipedia", "https://en.wikipedia.org/wiki/Cat")
                live(driver, "Wikimedia", "https://commons.wikimedia.org/wiki/Category:Sunsets")
                live(driver, "Flickr", "https://www.flickr.com/explore")
