"""Real Firefox smoke test; not a performance benchmark or stable release gate yet."""
import functools
import json
import pathlib
import shutil
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from PIL import Image
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

reports = pathlib.Path('reports')
reports.mkdir(exist_ok=True)
report = {'status': 'failed', 'checks': [], 'benchmark': False}
driver = server = None
try:
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        xpi = root / 'candidate.xpi'
        shutil.copyfile(sys.argv[1], xpi)
        # The original is not embedded on the test page; it must be resolved from the link.
        Image.new('RGB', (6000, 4000), (36, 100, 170)).save(root / 'original.jpg', quality=95)
        Image.new('RGB', (160, 100), (36, 100, 170)).save(root / 'thumb.jpg')
        (root / 'index.html').write_text('<!doctype html><title>Imagus fixture</title><body style="padding:80px"><a href="original.jpg" id="target"><img src="thumb.jpg" width="160" height="100"></a><div id="away" style="position:absolute;right:20px;bottom:20px;width:100px;height:100px">Away</div></body>', encoding='utf-8')
        server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(SimpleHTTPRequestHandler, directory=tmp))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        options = webdriver.FirefoxOptions()
        options.add_argument('-headless')
        driver = webdriver.Firefox(options=options)
        driver.set_window_size(1280, 900)
        report['firefox_version'] = driver.capabilities.get('browserVersion')
        addon = driver.install_addon(str(xpi), temporary=True)
        assert addon == 'imagus-modern-enhanced@yourdomain.com', addon
        report['checks'].append({'name': 'temporary_addon_install', 'status': 'passed'})
        driver.get(f'http://127.0.0.1:{server.server_port}/index.html')
        time.sleep(2)  # allow background initialization in a fresh profile
        target = driver.find_element(By.CSS_SELECTOR, '#target img')
        ActionChains(driver).move_to_element(target).perform()
        # Require a visible, decoded original, not merely the thumbnail or a loaded URL.
        visible = '''return Array.from(document.images).some(i=>{const r=i.getBoundingClientRect(),s=getComputedStyle(i);return i.naturalWidth===6000&&i.naturalHeight===4000&&r.width>0&&r.height>0&&s.visibility==='visible'&&s.display!=='none'&&i.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});});'''
        WebDriverWait(driver, 15).until(lambda d: d.execute_script(visible))
        report['checks'].append({'name':'visible_original_24mp','status':'passed','width':6000,'height':4000})
        driver.save_screenshot(str(reports / 'preview.png'))
        report['status'] = 'passed'
except Exception as exc:
    report['error'] = str(exc)
    if driver:
        try: driver.save_screenshot(str(reports / 'failure.png'))
        except Exception: pass
    raise
finally:
    if driver: driver.quit()
    if server: server.shutdown(); server.server_close()
    (reports / 'firefox-smoke.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
