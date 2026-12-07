"""Controlled original-image benchmark with temporary test-only instrumentation."""
import functools
import json
import time
from urllib.parse import urlsplit, parse_qs
import pathlib
import zipfile
import statistics
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

SIZES = [(2000, 2000), (4000, 3000), (6000, 4000)]
TRIALS = 5
REPORT = pathlib.Path("reports/image-benchmark.json")
REPORT.parent.mkdir(exist_ok=True)
result = {"status": "failed", "metric": "pointerenter to first visible original observed by requestAnimationFrame (ms)", "samples": [], "groups": [], "trials_per_group": TRIALS}
driver = server = None
PRELOAD_MODE = 1


def prepare_test_xpi(source, destination):
    """Patch only temporary benchmark archives, never distributable builds."""
    anchor = "            PVI.CNT.src = src;\n            PVI.checkContentRediness(src, true);"
    marker = '            doc.documentElement.setAttribute("data-ci-image-stage", JSON.stringify({preload: cfg.hz.preload, time: performance.now(), url: src}));\n'
    with zipfile.ZipFile(source) as original, zipfile.ZipFile(destination, "w") as target:
        for entry in original.infolist():
            data = original.read(entry.filename)
            if entry.filename == "defaults.jsn":
                prefs = json.loads(data)
                prefs["hz"]["preload"] = PRELOAD_MODE
                data = json.dumps(prefs).encode("utf-8")
            elif entry.filename == "includes/content.js":
                code = data.decode("utf-8")
                assert code.count(anchor) == 1, "Benchmark instrumentation anchor changed"
                data = code.replace(anchor, marker + anchor).encode("utf-8")
            target.writestr(entry, data)
    result["requested_preload"] = PRELOAD_MODE
    result["test_only_instrumentation"] = True


class Handler(SimpleHTTPRequestHandler):
    def copyfile(self, source, outputfile):
        slow = parse_qs(urlsplit(self.path).query).get("slow") == ["1"]
        if not slow:
            return super().copyfile(source, outputfile)
        # Deliberately delay first bytes and pace the response at ~4 MiB/s.
        time.sleep(0.2)
        try:
            while True:
                chunk = source.read(65536)
                if not chunk:
                    break
                outputfile.write(chunk)
                outputfile.flush()
                time.sleep(len(chunk) / (4 * 1024 * 1024))
        except (BrokenPipeError, ConnectionResetError):
            pass

    def end_headers(self):
        self.send_header("Cache-Control", "public, max-age=3600")
        super().end_headers()

def measure(driver, url, width, height):
    driver.get(url)
    target = driver.find_element(By.ID, "target")
    ActionChains(driver).move_to_element(driver.find_element(By.ID, "away")).perform()
    driver.execute_script("""
        const target = arguments[0], w = arguments[1], h = arguments[2];
        window.previewTiming = null;
        document.documentElement.removeAttribute("data-ci-image-stage");
        target.addEventListener('pointerenter', () => {
            const start = performance.now();
            function poll() {
                const found = Array.from(document.images).find(i => {
                    const r = i.getBoundingClientRect();
                    return i.naturalWidth === w && i.naturalHeight === h &&
                        r.width > 0 && r.height > 0 &&
                        i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
                });
                if (found) {
                    const stage = JSON.parse(document.documentElement.getAttribute("data-ci-image-stage") || "null");
                    if (stage && stage.time >= start && new URL(stage.url, location.href).href === found.src) {
                        const now = performance.now();
                        window.previewTiming = {ms: now - start, preload: stage.preload,
                            hover_to_source_ms: stage.time - start,
                            source_to_visible_ms: now - stage.time,
                            complete_at_visible: found.complete};
                    }
                }
                if (!window.previewTiming && performance.now() - start < 15000) requestAnimationFrame(poll);
            }
            requestAnimationFrame(poll);
        }, {once:true});
    """, target, width, height)
    ActionChains(driver).move_to_element(target).perform()
    return WebDriverWait(driver, 17, poll_frequency=0.05).until(
        lambda d: d.execute_script("return window.previewTiming") or False)

try:
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        xpi = root / "candidate.xpi"
        prepare_test_xpi(sys.argv[1], xpi)
        Image.new("RGB", (160, 100), (36, 100, 170)).save(root / "thumb.jpg")
        for w, h in SIZES:
            # Fixed patterned content, deterministic and identical between runs.
            tile = Image.effect_mandelbrot((512, 512), (-2, -1.5, 1, 1.5), 64).convert("RGB")
            im = Image.new("RGB", (w, h))
            for x in range(0, w, 512):
                for y in range(0, h, 512):
                    im.paste(tile, (x, y))
            im.save(root / f"{w}x{h}.jpg", quality=95)
            for i in range(TRIALS):
                for suffix, query in (("", ""), ("-slow", "&amp;slow=1")):
                    (root / f"{w}x{h}-{i}{suffix}.html").write_text(
                        f'<!doctype html><body style="padding:80px"><a href="{w}x{h}.jpg?trial={i}{query}"><img id="target" src="thumb.jpg" width="160" height="100"></a><div id="away" style="position:fixed;right:20px;bottom:20px;width:100px;height:100px">Away</div></body>', encoding="utf-8")
        server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=tmp))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        options = webdriver.FirefoxOptions()
        options.add_argument("-headless")
        driver = webdriver.Firefox(options=options)
        driver.set_window_size(1280, 900)
        result["firefox_version"] = driver.capabilities.get("browserVersion")
        result["addon_id"] = driver.install_addon(str(xpi), temporary=True)
        assert result["addon_id"] == "imagus-modern-enhanced@yourdomain.com"
        # Initialize the extension before collecting samples.
        time.sleep(2)
        for w, h in SIZES:
            for i in range(TRIALS):
                url = f"http://127.0.0.1:{server.server_port}/{w}x{h}-{i}.html"
                for scenario in ("unique_url", "repeat_url", "slow_unique_url"):
                    timing = measure(driver, url.replace(".html", "-slow.html") if scenario == "slow_unique_url" else url, w, h)
                    assert timing["preload"] == PRELOAD_MODE, timing
                    result["samples"].append({"width": w, "height": h, "trial": i, "scenario": scenario, **timing})
            for scenario in ("unique_url", "repeat_url", "slow_unique_url"):
                values = sorted(s["ms"] for s in result["samples"] if s["width"] == w and s["height"] == h and s["scenario"] == scenario)
                result["groups"].append({"width": w, "height": h, "scenario": scenario, "n": len(values), "median_ms": statistics.median(values), "max_ms": max(values), "median_hover_to_source_ms": statistics.median(s["hover_to_source_ms"] for s in result["samples"] if s["width"] == w and s["height"] == h and s["scenario"] == scenario), "median_source_to_visible_ms": statistics.median(s["source_to_visible_ms"] for s in result["samples"] if s["width"] == w and s["height"] == h and s["scenario"] == scenario)})
        result["status"] = "passed"
        print(json.dumps(result["groups"], indent=2))
except Exception as exc:
    result["error"] = repr(exc)
    if driver:
        try: driver.save_screenshot("reports/benchmark-failure.png")
        except Exception: pass
    raise
finally:
    REPORT.write_text(json.dumps(result, indent=2), encoding="utf-8")
    if driver: driver.quit()
    if server: server.shutdown(); server.server_close()
