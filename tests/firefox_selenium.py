"""Firefox smoke test with local fixtures and an isolated WebDriver profile."""
import functools
import http.server
import json
import pathlib
import tempfile
import threading
import time
import zipfile

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

Path = pathlib.Path
out = Path("firefox-results")
out.mkdir(exist_ok=True)
manifest = json.loads(Path("manifest.json").read_text())
options = webdriver.FirefoxOptions()
options.add_argument("-headless")

with tempfile.TemporaryDirectory() as tmp:
    site = Path(tmp) / "site"
    site.mkdir()
    (site / "index.html").write_text(
        '<body style="padding:100px"><a href="/large.png">'
        '<img id="thumb" src="/large.png" width="80" height="60"></a>'
        '<button style="position:fixed;bottom:20px;left:20px">Away</button></body>'
    )
    from PIL import Image
    Image.new("RGB", (800, 600), "#2255aa").save(site / "large.png")
    xpi = Path(tmp) / "imagus.xpi"
    with zipfile.ZipFile(xpi, "w") as archive:
        for folder in ["_locales", "includes", "js", "css"]:
            for file in Path(folder).rglob("*"):
                if file.is_file():
                    archive.write(file)
        for pattern in ["*.html", "*.png", "*.jsn", "manifest.json", "info.json"]:
            for file in Path(".").glob(pattern):
                archive.write(file)

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        driver = webdriver.Firefox(options=options)
        try:
            driver.set_window_size(1280, 900)
            addon = driver.install_addon(str(xpi), temporary=True)
            assert addon == manifest["browser_specific_settings"]["gecko"]["id"]
            report = dict(firefox=driver.capabilities["browserVersion"],
                          extension=manifest["version"], addon=addon, hover_ms=[])
            print(report, flush=True)
            driver.get(f"http://127.0.0.1:{server.server_port}/")
            thumb = driver.find_element(By.ID, "thumb")
            away = driver.find_element(By.TAG_NAME, "button")
            wait = WebDriverWait(driver, 12, poll_frequency=0.1)
            def preview(browser):
                return browser.execute_script("""
                    return [...document.images].some(i => i.id !== 'thumb' &&
                        i.src.endsWith('/large.png') && i.naturalWidth === 800 &&
                        i.getBoundingClientRect().width > 100 &&
                        i.checkVisibility({opacityProperty:true,visibilityProperty:true}));
                """)
            time.sleep(2)  # Allow asynchronous extension startup.
            for n in range(2):
                assert not preview(driver)
                start = time.monotonic()
                ActionChains(driver).move_to_element(thumb).perform()
                wait.until(preview, "No enlarged image after hover")
                report["hover_ms"].append(round((time.monotonic() - start) * 1000))
                if n == 0:
                    # The stock manifest has no download grant in this profile.
                    ActionChains(driver).key_down(Keys.CONTROL).send_keys("s").key_up(Keys.CONTROL).perform()
                    wait.until(lambda d: "could not start the download" in
                               d.find_element(By.CSS_SELECTOR, '[role="alert"]').text)
                    print("PASS: denied download reported before next hover")
                driver.save_screenshot(str(out / f"preview-{n}.png"))
                ActionChains(driver).move_to_element(away).perform()
                wait.until_not(preview, "Preview stayed open after pointer exit")
            report["passed"] = True
        finally:
            try:
                (out / "result.json").write_text(json.dumps(locals().get("report", {}), indent=2))
                driver.save_screenshot(str(out / "final.png"))
                (out / "page.html").write_text(driver.page_source)
            finally:
                driver.quit()
                server.shutdown()
