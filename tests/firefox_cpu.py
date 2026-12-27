"""Compare Firefox on a single runner. Only use deterministic loopback fixtures."""
import collections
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
import zipfile

from PIL import Image
import psutil
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By

BASE = "3bb3eb1521445beefbe459e4efd9239f8d84b78a"
# Rotate order to distribute startup and host load effects.
OVERRIDES = {
    "no_effects": {"popupEffectEnabled": False},
    "fade_only": {"popupEffectScale": False},
    "scale_only": {"popupEffectFade": False},
    "quality": {"popupEffectDuration": 160},
    "performance": {"popupEffectEnabled": False, "popupEffectFade": False,
                    "popupEffectScale": False},
}
PROFILE = os.getenv("PROFILE", "effects")
EFFECTS = PROFILE == "effects"
MODES = (["current", "fade_only", "scale_only", "quality"] if EFFECTS
         else ["before", "current", "plain", "no_effects"])
if PROFILE == "profiles":
    MODES = ["quality", "balanced", "performance"]
offset = int(os.environ["ORDER"])
results = []


def build(tmp, mode):
    ref = BASE if mode == "before" else "HEAD"
    archive = tmp / "source.zip"
    subprocess.run(["git", "archive", "--format=zip", "-o", str(archive), ref,
                    "_locales", "includes", "js", "css", "*.html", "*.png",
                    "*.jsn", "manifest.json", "info.json"], check=True)
    xpi = tmp / "test.xpi"
    with zipfile.ZipFile(archive) as src, zipfile.ZipFile(xpi, "w", zipfile.ZIP_DEFLATED) as dst:
        for name in src.namelist():
            if name.endswith("/") or ("/" in name and name.split("/")[0] not in
                                      {"_locales", "includes", "js", "css"}):
                continue
            content = src.read(name)
            if mode in OVERRIDES and name == "defaults.jsn":
                settings = json.loads(content)
                settings["hz"].update(OVERRIDES[mode])
                content = json.dumps(settings)
            dst.writestr(name, content)
    return xpi


def snapshot(root):
    cpu, threads = {}, {}
    memory = 0
    for process in [root] + root.children(recursive=True):
        try:
            times = process.cpu_times()
            cpu[process.pid] = times.user + times.system
            memory += process.memory_full_info().pss
            for thread in process.threads():
                threads[process.pid, thread.id] = thread.user_time + thread.system_time
        except psutil.NoSuchProcess:
            continue
    return cpu, threads, memory / 1048576


def measure(root, mode, phase, action):
    start = time.monotonic()
    prev, prev_threads, ram = snapshot(root)
    first = start
    samples = []
    by_thread = collections.Counter()
    done = threading.Event()

    def sample():
        nonlocal prev, prev_threads, start
        while True:
            final = done.wait(0.5)
            cpu, threads, memory = snapshot(root)
            now = time.monotonic()
            delta = sum(max(0, t - prev.get(pid, 0)) for pid, t in cpu.items())
            samples.append((now - start, delta, memory))
            for (pid, tid), t in threads.items():
                diff = t - prev_threads.get((pid, tid), 0)
                if diff <= 0:
                    continue
                try:
                    label = Path(f"/proc/{pid}/task/{tid}/comm").read_text().strip()
                except OSError:
                    label = "exited"
                if pid == tid:
                    label = "Firefox main" if pid == root.pid else "child main"
                by_thread[label] += diff
            start, prev, prev_threads = now, cpu, threads
            if final:
                return

    monitor = threading.Thread(target=sample)
    monitor.start()
    try:
        action()
    finally:
        done.set()
        monitor.join()
    elapsed = start - first
    assert len(samples) >= 5 and abs(time.monotonic() - start) < 1
    seconds = sum(x[1] for x in samples)
    result = dict(mode=mode, phase=phase, elapsed=round(elapsed, 2), cpu_s=round(seconds, 2),
                  pct=round(100 * seconds / elapsed, 1),
                  pss=round(statistics.median([ram] + [x[2] for x in samples]), 1),
                  peak_pss=round(max([ram] + [x[2] for x in samples]), 1),
                  top={k:round(v, 2) for k,v in by_thread.most_common(6)})
    print("CPU", json.dumps(result), flush=True)
    results.append(dict(**result, samples=samples))
    Path("cpu.json").write_text(json.dumps(results, indent=2))


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def measure_appearance(driver, mode, links, away):
    # Separate phase so frame observation doesn't inflate active CPU samples.
    observations = []
    for i in range(12):
        link = links[i % len(links)]
        driver.execute_script("""
            const target = arguments[0];
            window.previewTiming = null;
            target.addEventListener("mouseover", () => {
                const start = performance.now();
                let first = null;
                function frame() {
                    const ms = performance.now() - start;
                    const image = [...document.images].find(i => i.src === target.href &&
                        i.naturalWidth === 1024 && i.getBoundingClientRect().width > 150 &&
                        i.checkVisibility({opacityProperty:true, visibilityProperty:true}));
                    if (image) {
                        const style = getComputedStyle(image.parentElement);
                        if (first === null) first = ms;
                        if (Number(style.opacity) >= 0.999) {
                            window.previewTiming = [first, ms, Math.max(...style.transitionDuration
                                .split(",").map(t => parseFloat(t) * 1000))];
                            return;
                        }
                    }
                    if (ms < 3000) requestAnimationFrame(frame);
                }
                requestAnimationFrame(frame);
            }, {once:true, capture:true});
        """, link)
        ActionChains(driver, duration=100).move_to_element(link).perform()
        time.sleep(0.75)
        timing = driver.execute_script("return window.previewTiming")
        if timing is None:
            time.sleep(2.4)
            timing = driver.execute_script("return window.previewTiming")
        assert timing and round(timing[2]) == {"quality":160, "balanced":80, "performance":0}[mode], (mode, timing)
        observations.append([round(timing[0], 1), round(timing[1], 1)])
        ActionChains(driver, duration=100).move_to_element(away).perform()
        time.sleep(0.25)
    result = dict(mode=mode, phase="appearance", first_and_opaque_ms=observations)
    print("CPU", json.dumps(result), flush=True)
    results.append(result)
    Path("cpu.json").write_text(json.dumps(results, indent=2))


def run(mode, tmp, url):
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
    xpi = build(tmp, mode) if mode != "plain" else None
    with webdriver.Firefox(options=options, service=webdriver.FirefoxService(
            executable_path=shutil.which("geckodriver"))) as driver:
        root = psutil.Process(driver.capabilities["moz:processID"])
        driver.set_window_size(1280, 900)
        if xpi:
            driver.install_addon(str(xpi), temporary=True)
        driver.get(url)
        links = driver.find_elements(By.TAG_NAME, "a")
        away = driver.find_element(By.TAG_NAME, "button")
        time.sleep(2)

        def cycle(i):
            # Fixed waits and identical WebDriver calls in all four conditions.
            ActionChains(driver, duration=100).move_to_element(links[i % 6]).perform()
            time.sleep(0.55)
            visible = driver.execute_script("""
                return [...document.images].some(i => i.src === arguments[0].href &&
                    i.naturalWidth===1024 && i.getBoundingClientRect().width>150 &&
                    i.checkVisibility({opacityProperty:true,visibilityProperty:true}));
            """, links[i % 6])
            assert visible == bool(xpi), (mode, i, visible)
            ActionChains(driver, duration=100).move_to_element(away).perform()
            time.sleep(0.24)
            assert driver.execute_script("""
                return ![...document.images].some(i => i.naturalWidth===1024 &&
                    i.getBoundingClientRect().width>150 &&
                    i.checkVisibility({opacityProperty:true,visibilityProperty:true}));
            """)

        cycle(0)
        measure(root, mode, "idle", lambda: time.sleep(5))
        for block in ["early", "warm"]:
            measure(root, mode, block, lambda: [cycle(i) for i in range(12)])
            measure(root, mode, block + "_idle", lambda: time.sleep(5))
        if PROFILE == "profiles":
            measure_appearance(driver, mode, links, away)


with tempfile.TemporaryDirectory() as directory:
    tmp = Path(directory)
    site = tmp / "site"
    site.mkdir()
    for i in range(6):
        Image.new("RGB", (1024,768), (30*i,110,200)).save(site / f"image{i}.png")
    (site / "index.html").write_text('<body style="padding:80px">' + "".join(
        f'<a style="display:inline-block;width:100px;height:80px;background:#def" href="/image{i}.png">image{i}</a>'
        for i in range(6)) + '<button style="position:fixed;bottom:15px;left:15px">Away</button>')
    handler = functools.partial(Handler, directory=str(site))
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        for mode in MODES[offset:] + MODES[:offset]:
            run(mode, tmp, f"http://127.0.0.1:{server.server_port}/")
        server.shutdown()
