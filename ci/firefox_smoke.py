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
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC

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
        driver = webdriver.Firefox(options=options, service=Service(service_args=['--allow-system-access']))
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
        # Discover the real extension UUID from Firefox's profile preference.
        # No modifications to the installed extension or its manifest.
        driver.set_context("chrome")
        try:
            extension_uuid = driver.execute_script("""
                return JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids"))[arguments[0]];
            """, addon)
        finally:
            driver.set_context("content")
        assert extension_uuid, "Extension UUID not found"
        # Exercise the real settings checkbox and normal Save path.
        driver.get(f"moz-extension://{extension_uuid}/options.html#settings")
        settings_wait=WebDriverWait(driver,25)
        settings_wait.until(lambda d:d.execute_script("return typeof cfg !== 'undefined' && cfg && cfg.hz && typeof cfg.hz.adaptiveHover === 'boolean'"))
        # Exercise the production hello path from real HTTP content-script
        # contexts. Profile host is derived from the browser's message sender.
        driver.set_script_timeout(45)
        profile_result=driver.execute_async_script("""
            const port=arguments[0], done=arguments[arguments.length-1];
            (async()=>{
                const read=async()=>JSON.parse((await browser.storage.local.get('hz')).hz);
                const original=await read();
                const pause=()=>new Promise(r=>setTimeout(r,100));
                const save=async(hz, expected)=>{
                    browser.runtime.sendMessage({cmd:'savePrefs',prefs:{hz}}).catch(()=>{});
                    for(let i=0;i<100;i++){
                        const current=await read();
                        if(JSON.stringify(current.siteProfiles)===JSON.stringify(expected))return current;
                        await pause();
                    }
                    throw Error('Profiles did not reach storage');
                };
                const expected=[{host:'127.0.0.1',overrides:{delay:725,adaptiveHover:true,preload:0}}];
                const tabs=[];
                try {
                    const current=await save({...original,siteProfiles:[
                        {host:' 127.0.0.1 ',overrides:{delay:725,adaptiveHover:true,preload:0,history:true}},
                        {host:'127.0.0.1',overrides:{delay:1}},
                        {host:'https://invalid.example/path',overrides:{delay:1}},
                        {host:'invalid.example',overrides:{delay:-1,preload:5,adaptiveHover:'true'}}
                    ]},expected);
                    if(current.delay!==original.delay)throw Error('Global delay changed');
                    const inspect=async(host)=>{
                        const tab=await browser.tabs.create({url:'http://'+host+':'+port+'/index.html',active:false});
                        tabs.push(tab.id);
                        for(let i=0;i<100;i++){
                            try {
                                const result=await browser.tabs.executeScript(tab.id,{code:
                                    "(async()=>{const r=await browser.runtime.sendMessage({cmd:'hello',need_sieve:false});const h=r.prefs.hz;return {delay:h.delay,adaptiveHover:h.adaptiveHover,preload:h.preload,history:h.history,profileList:'siteProfiles' in h,allow:r.allow,sievePending:r.prefs.sievePending};})()"});
                                if(result&&result[0])return result[0];
                            }catch(e){}
                            await pause();
                        }
                        throw Error('No content-script hello response for '+host);
                    };
                    const matched=await inspect('127.0.0.1'), unmatched=await inspect('localhost');
                    if(matched.delay!==725||matched.adaptiveHover!==true||matched.preload!==0||
                        unmatched.delay!==original.delay||unmatched.adaptiveHover!==original.adaptiveHover||
                        unmatched.preload!==original.preload||matched.history!==original.history||
                        matched.profileList||unmatched.profileList||!matched.allow||!unmatched.allow||
                        !matched.sievePending||!unmatched.sievePending)throw Error(JSON.stringify({matched,unmatched}));
                    const ordinarySave={...original};delete ordinarySave.siteProfiles;
                    await save(ordinarySave,expected);
                    return {ok:true,matched,unmatched};
                } finally {
                    for(const id of tabs)await browser.tabs.remove(id).catch(()=>{});
                    await save(original,original.siteProfiles);
                }
            })().then(done,e=>done({ok:false,error:String(e)}));
        """,server.server_port)
        assert profile_result.get("ok"), profile_result
        report["checks"].append({"name":"site_profiles_real_content_hello","status":"passed","result":profile_result})
        # Test the real profile editor, including persistence, edit and deletion.
        driver.get(f"moz-extension://{extension_uuid}/options.html?ci=profiles#profiles")
        settings_wait.until(EC.element_to_be_clickable((By.ID,"site_profile_save")))
        host=driver.find_element(By.ID,"site_profile_host")
        host.send_keys("Example.COM")
        driver.find_element(By.ID,"site_profile_save").click()
        assert "at least one override" in driver.find_element(By.ID,"site_profile_status").text
        from selenium.webdriver.support.ui import Select
        Select(driver.find_element(By.ID,"site_profile_delay_mode")).select_by_value("override")
        delay=driver.find_element(By.ID,"site_profile_delay")
        delay.clear()
        delay.send_keys("450")
        Select(driver.find_element(By.ID,"site_profile_adaptive")).select_by_value("on")
        driver.find_element(By.ID,"site_profile_save").click()
        settings_wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR,'button[aria-label="Edit example.com"]')))
        driver.refresh()
        settings_wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR,'button[aria-label="Edit example.com"]'))).click()
        assert driver.find_element(By.ID,"site_profile_delay").get_attribute("value")=="450"
        assert Select(driver.find_element(By.ID,"site_profile_preload")).first_selected_option.get_attribute("value")=="inherit"
        Select(driver.find_element(By.ID,"site_profile_adaptive")).select_by_value("off")
        driver.find_element(By.ID,"site_profile_save").click()
        settings_wait.until(lambda d:"Adaptive Hover: Off" in d.find_element(By.ID,"site_profiles_list").text)
        driver.find_element(By.CSS_SELECTOR,'button[aria-label="Delete example.com"]').click()
        settings_wait.until(EC.alert_is_present()).accept()
        settings_wait.until(lambda d:"No site profiles yet" in d.find_element(By.ID,"site_profiles_list").text)
        assert driver.execute_async_script("""const done=arguments[arguments.length-1];
            browser.storage.local.get('hz').then(x=>done(JSON.parse(x.hz).siteProfiles.length===0),()=>done(false));""")
        report["checks"].append({"name":"site_profiles_editor_create_edit_delete","status":"passed"})
        # Verify parent scope, per-property inheritance and real editor preview.
        driver.get(f"moz-extension://{extension_uuid}/options.html?ci=parent#profiles/example.com")
        settings_wait.until(lambda d:d.find_element(By.ID,"site_profile_host").get_attribute("value")=="example.com")
        driver.find_element(By.CSS_SELECTOR,'label.checkbox[for="site_profile_subdomains"]').click()
        Select(driver.find_element(By.ID,"site_profile_delay_mode")).select_by_value("override")
        delay=driver.find_element(By.ID,"site_profile_delay")
        delay.clear()
        delay.send_keys("650")
        driver.find_element(By.ID,"site_profile_save").click()
        settings_wait.until(lambda d:"includes subdomains" in d.find_element(By.ID,"site_profiles_list").text)
        driver.get(f"moz-extension://{extension_uuid}/options.html?ci=child#profiles/www.example.com")
        settings_wait.until(lambda d:d.find_element(By.ID,"site_profile_host").get_attribute("value")=="www.example.com")
        assert "650 ms (example.com)" in driver.find_element(By.ID,"site_profile_effective").text
        Select(driver.find_element(By.ID,"site_profile_adaptive")).select_by_value("on")
        assert "On (Custom)" in driver.find_element(By.ID,"site_profile_effective").text
        driver.find_element(By.ID,"site_profile_save").click()
        settings_wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR,'button[aria-label="Edit www.example.com"]')))
        filter_box=driver.find_element(By.ID,"site_profile_filter")
        filter_box.send_keys("www.")
        assert len(driver.find_elements(By.CSS_SELECTOR,".site_profile_row"))==1
        filter_box.clear()
        filter_box.send_keys("not-found")
        assert "No matching profiles" in driver.find_element(By.ID,"site_profiles_list").text
        filter_box.clear()
        # Exercise actual export serializer and import/normalization of saved profiles.
        roundtrip=driver.execute_async_script("""const done=arguments[arguments.length-1];
            (async()=>{
                const saved=await browser.runtime.sendMessage({cmd:'site_profiles_get'});
                const before=JSON.parse((await browser.storage.local.get('hz')).hz);
                const exported=JSON.parse(JSON.stringify({hz:before}));
                const expected=[{host:'example.com',overrides:{delay:650},includeSubdomains:true},
                    {host:'www.example.com',overrides:{adaptiveHover:true}}];
                if(JSON.stringify(saved.profiles)!==JSON.stringify(expected)||
                    JSON.stringify(exported.hz.siteProfiles)!==JSON.stringify(expected))throw Error('Profile roundtrip shape');
                const cleared=await browser.runtime.sendMessage({cmd:'site_profiles_save',previous:saved.profiles,profiles:[]});
                if(!cleared.ok)throw Error(cleared.error);
                browser.runtime.sendMessage({cmd:'savePrefs',prefs:exported}).catch(()=>{});
                for(let i=0;i<100;i++){
                    const current=await browser.runtime.sendMessage({cmd:'site_profiles_get'});
                    if(JSON.stringify(current.profiles)===JSON.stringify(expected)){
                        const clean=await browser.runtime.sendMessage({cmd:'site_profiles_save',previous:current.profiles,profiles:[]});
                        if(!clean.ok)throw Error(clean.error);
                        return {ok:true};
                    }
                    await new Promise(r=>setTimeout(r,100));
                }
                throw Error('Import did not restore profile scope');
            })().then(done,e=>done({ok:false,error:String(e)}));""")
        assert roundtrip.get("ok"), roundtrip
        report["checks"].append({"name":"site_profiles_scope_filter_and_storage_roundtrip","status":"passed"})

        # Open the actual popup document as a tab for WebDriver access.
        # Its profile loader uses real browser tab IDs and the background API.
        fixture_id=driver.execute_async_script("""const done=arguments[arguments.length-1];
            browser.tabs.create({url:arguments[0],active:false}).then(t=>done(t.id),()=>done(null));""",
            f"http://127.0.0.1:{server.server_port}/index.html")
        assert isinstance(fixture_id,int)
        driver.get(f"moz-extension://{extension_uuid}/options.html?ci=toolbar#profiles/127.0.0.1")
        settings_wait.until(lambda d:d.find_element(By.ID,"site_profile_host").get_attribute("value")=="127.0.0.1")
        Select(driver.find_element(By.ID,"site_profile_adaptive")).select_by_value("on")
        driver.find_element(By.ID,"site_profile_save").click()
        settings_wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR,'button[aria-label="Edit 127.0.0.1"]')))
        driver.get(f"moz-extension://{extension_uuid}/popup.html")
        settings_wait.until(lambda d:"HTTP(S)" in d.find_element(By.ID,"profile_summary").text)
        assert not driver.find_element(By.ID,"open_site_profile").is_enabled()
        driver.execute_script("loadCurrentSiteProfile(arguments[0])",fixture_id)
        settings_wait.until(lambda d:d.find_element(By.ID,"open_site_profile").text=="Edit site profile" and d.find_element(By.ID,"open_site_profile").is_enabled())
        assert driver.find_element(By.ID,"profile_host").text=="127.0.0.1"
        assert driver.find_element(By.ID,"profile_adaptive").text=="Enabled · Custom"
        assert "Global" in driver.find_element(By.ID,"profile_delay").text
        # Exercise actual tab creation instead of replacing a page-global
        # function from Selenium's isolated script context.
        previous_handles=set(driver.window_handles)
        driver.find_element(By.ID,"open_site_profile").click()
        new_handle=settings_wait.until(lambda d:next(iter(set(d.window_handles)-previous_handles),False))
        driver.switch_to.window(new_handle)
        settings_wait.until(lambda d:d.current_url==f"moz-extension://{extension_uuid}/options.html#profiles/127.0.0.1")
        settings_wait.until(lambda d:d.find_element(By.ID,"site_profile_host").get_attribute("value")=="127.0.0.1")
        assert Select(driver.find_element(By.ID,"site_profile_adaptive")).first_selected_option.get_attribute("value")=="on"
        driver.find_element(By.CSS_SELECTOR,'button[aria-label="Delete 127.0.0.1"]').click()
        settings_wait.until(EC.alert_is_present()).accept()
        settings_wait.until(lambda d:"No site profiles yet" in d.find_element(By.ID,"site_profiles_list").text)
        driver.get(f"moz-extension://{extension_uuid}/popup.html?ci=global")
        settings_wait.until(lambda d:"HTTP(S)" in d.find_element(By.ID,"profile_summary").text)
        driver.execute_script("loadCurrentSiteProfile(arguments[0])",fixture_id)
        settings_wait.until(lambda d:d.find_element(By.ID,"open_site_profile").text=="Create site profile" and d.find_element(By.ID,"open_site_profile").is_enabled())
        assert driver.find_element(By.ID,"profile_summary").text=="Using global preferences"
        driver.execute_async_script("""const done=arguments[arguments.length-1];
            browser.tabs.remove(arguments[0]).then(()=>done(true),()=>done(false));""",fixture_id)
        report["checks"].append({"name":"toolbar_site_profile_summary_and_editor_route","status":"passed"})

        driver.get(f"moz-extension://{extension_uuid}/options.html#settings")
        settings_wait.until(lambda d:d.execute_script("return document.body.style.display==='block' && typeof cfg!=='undefined' && cfg && cfg.hz"))
        # Verify actual computed card backgrounds in every supported theme.
        original_theme = driver.execute_script("return document.body.dataset.theme")
        theme_surfaces = {}
        try:
            for theme in ("LIGHT_MODERN", "DARK_MODERN", "HIGH_CONTRAST_MODERN", "SYSTEM_MODERN"):
                driver.execute_script("applySettingsTheme(arguments[0])", theme)
                settings_wait.until(lambda d:d.execute_script("""const link=document.getElementById('theme_stylesheet');
                    return link.sheet && link.sheet.href.endsWith('/'+arguments[0]+'.css') && link.sheet.cssRules.length>0;""",theme))
                colors = driver.execute_script("""return Array.from(document.querySelectorAll('section fieldset')).map(e=>({
                    group:e.querySelector('legend')?.textContent.trim()||e.className,
                    color:getComputedStyle(e).backgroundColor
                }));""")
                assert len(colors)>=15, colors
                assert len({c["color"] for c in colors})==1, (theme, colors)
                theme_surfaces[theme]={"cards":len(colors),"color":colors[0]["color"]}
        finally:
            driver.execute_script("applySettingsTheme(arguments[0])", original_theme)
            settings_wait.until(lambda d:d.execute_script("""const link=document.getElementById('theme_stylesheet');
                return link.sheet && link.sheet.href.endsWith('/'+arguments[0]+'.css');""",original_theme))
        report["checks"].append({"name":"consistent_settings_card_surfaces","status":"passed","themes":theme_surfaces})
        # Validate visible row geometry, not just the presence of a CSS rule.
        # Include the reported numeric control, select, checkbox and profile fields.
        geometry_cases = {"performance":["hz_delay","hz_preload","hz_adaptiveHover"],
            "appearance":["hz_settingsCSS","hz_LDRsize","hz_LDRpreset"],
            "media":["hz_mediaVolume","hz_displayFit","hz_imageSmoothing"],
            "profiles":["site_profile_host","site_profile_adaptive"]}
        original_density=driver.execute_script("return document.body.dataset.density")
        original_size=driver.get_window_size()
        measured=0
        try:
            for width in (1280,560):
                driver.set_window_size(width,900)
                for density in ("comfortable","compact"):
                    driver.execute_script("document.body.dataset.density=arguments[0]",density)
                    for route, ids in geometry_cases.items():
                        driver.execute_script("location.hash=arguments[0]",route)
                        settings_wait.until(lambda d:d.execute_script("return document.getElementById(arguments[0]+'_sec').style.display==='block' && document.querySelector('#nav_menu a.active').hash==='#'+arguments[0]",route))
                        results=driver.execute_script("""return arguments[0].map(id=>{
                            const input=document.getElementById(id),row=input.closest('.prow'),
                                label=row.querySelector(':scope > label:not(.checkbox)'),
                                control=input.type==='checkbox'?input.nextElementSibling:input;
                            const r=row.getBoundingClientRect(),l=label.getBoundingClientRect(),c=control.getBoundingClientRect();
                            const inside=c.top>=r.top-1&&c.bottom<=r.bottom+1&&c.left>=r.left-1&&c.right<=r.right+1;
                            const narrow=innerWidth<=600;
                            return {id,inside,aligned:narrow?c.top>=l.bottom-1:Math.abs((l.top+l.bottom-c.top-c.bottom)/2)<=2,
                                display:getComputedStyle(row).display,width:innerWidth,density:document.body.dataset.density};
                        });""",ids)
                        assert all(v["inside"] and v["aligned"] and v["display"]=="grid" for v in results), results
                        measured+=len(results)
            driver.execute_script("location.hash='performance'")
            settings_wait.until(lambda d:d.execute_script("return document.getElementById('performance_sec').style.display==='block'"))
            assert driver.execute_script("""const r=document.getElementById('hz_delayOnIdle').closest('.prow');
                return document.body.classList.contains('advanced')||getComputedStyle(r).display==='none';""")
        finally:
            driver.set_window_size(original_size["width"],original_size["height"])
            driver.execute_script("document.body.dataset.density=arguments[0];location.hash='settings'",original_density)
            settings_wait.until(lambda d:d.execute_script("return document.getElementById('settings_sec').style.display==='block'"))
        report["checks"].append({"name":"settings_row_alignment_geometry","status":"passed","measurements":measured})
        # Independently enumerate static editable controls on all settings pages.
        # Search each by its stable identifier and verify a result points to it.
        settings_wait.until(lambda d: d.find_element(By.ID,"search_input").is_displayed())
        coverage = driver.execute_script("""const fields=Array.from(document.querySelectorAll('input, select, textarea'));
            const eligible=fields.filter(e=>(e.id==='tls_advanced'||(e.closest('section')&&e.closest('section').id.endsWith('_sec')))&&(e.id||e.name)&&!e.readOnly&&e.type!=='hidden'&&
                !e.closest('#sieve_container,#sieve_recovery_panel,#sieve_tips')&&
                !(()=>{for(let n=e;n&&n!==document.body;n=n.parentElement){
                    if(['opera','firefox','chrome','safari','maxthon'].some(p=>document.body.classList.contains(p)&&n.classList.contains(p)))return true;
                }return false;})());
            const input=document.getElementById('search_input'), missing=[];
            const counts={};
            for(const field of eligible){
                const key=field.id||field.name, section=field.closest('section')?.id||'toolbar';
                counts[section]=(counts[section]||0)+1;
                input.value=key; input.dispatchEvent(new Event('input',{bubbles:true}));
                const result=Array.from(document.querySelectorAll('#settings_search_list button')).find(b=>b.dataset.settingKey===key);
                if(!result){missing.push(key);continue;}
                const label=result.firstElementChild.textContent;
                input.value=label;input.dispatchEvent(new Event('input',{bubbles:true}));
                if(!Array.from(document.querySelectorAll('#settings_search_list button')).some(b=>b.dataset.settingKey===key))missing.push(key+' (label)');
            }
            input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));
            return {total:eligible.length,counts,missing,rawControls:fields.length,sectionCount:document.querySelectorAll('section').length,bodyClass:document.body.className};""")
        assert coverage["total"] >= 130, coverage
        assert not coverage["missing"], coverage
        report["checks"].append({"name":"global_settings_search_all_static_controls","status":"passed","coverage":coverage})
        # Exercise the actual global search UI, including the reported queries.
        for query, label, target, route in (
            ("adaptative hover", "Adaptive Hover", "hz_adaptiveHover", "performance"),
            ("display", "Fit mode", "hz_displayFit", "media"),
            ("Fast Resolver", "Fast Resolver", "fast_resolver_v2_enabled", "info"),
        ):
            driver.execute_script("""const e=document.getElementById('search_input');
                e.value=arguments[0]; e.dispatchEvent(new Event('input',{bubbles:true}));""",query)
            result=settings_wait.until(lambda d: next((e for e in d.find_elements(By.CSS_SELECTOR,"#settings_search_list button") if label.lower() in e.text.lower() and e.is_displayed()),False))
            result.click()
            settings_wait.until(lambda d:d.execute_script("""const e=document.getElementById(arguments[0]);
                return location.hash==='#'+arguments[1] && e.closest('.prow').classList.contains('settings_search_hit') && !!e.getClientRects().length;""",target,route))
        report["checks"].append({"name":"global_settings_search_reported_queries","status":"passed"})
        driver.get(f"moz-extension://{extension_uuid}/options.html#performance")
        settings_wait.until(lambda d:d.execute_script("return typeof cfg !== 'undefined' && cfg && cfg.hz && typeof cfg.hz.adaptiveHover === 'boolean'"))
        # Experiments are absent from Performance, and lazy-loaded in Info.
        def performance_status(d):
            return d.execute_script("""return Object.fromEntries(['fast_resolver_v2_status','sieve_overlay_status','optimization_dashboard_status'].map(id=>{
                const e=document.getElementById(id);return [id,{section:e.closest('section').id,text:e.textContent.trim()}];
            }));""")
        def performance_ready(d):
            states=performance_status(d)
            return (all(v["section"]=="info_sec" for v in states.values()) and
                states["fast_resolver_v2_status"]["text"].startswith(("Fast resolver ON","Fast resolver OFF")) and
                states["sieve_overlay_status"]["text"].startswith("Status:") and
                states["optimization_dashboard_status"]["text"].startswith("REDDIT_post overlay:") and
                "Runtime Sieve rules:" in states["optimization_dashboard_status"]["text"])
        assert driver.execute_script("""return !document.querySelector('#performance_sec #fast_resolver_v2_enabled, #performance_sec #sieve_overlay_enabled, #performance_sec #optimization_dashboard_refresh') &&
            document.getElementById('tls_resolveLRUMax').closest('section').id==='performance_sec';""")
        # Search navigation above deliberately expanded the details in the same
        # document. Hash navigation alone does not recreate the settings page.
        # Use a distinct document URL to test the initial collapsed state.
        driver.execute_script("window.__ciBeforeFreshInfo = true")
        driver.get(f"moz-extension://{extension_uuid}/options.html?ci=fresh-info#info")
        settings_wait.until(lambda d:d.execute_script("""return !window.__ciBeforeFreshInfo &&
            typeof cfg !== 'undefined' && cfg && cfg.hz &&
            document.body.style.display==='block' &&
            document.getElementById('experimental_optimizations').optimizationsReady;"""))
        assert not driver.execute_script("return document.getElementById('experimental_optimizations').open"), "Fresh Info must start with experiments collapsed"
        assert all(not v["text"] for v in performance_status(driver).values()), "Experiments should not load until expanded"
        driver.find_element(By.CSS_SELECTOR,"#experimental_optimizations > summary").click()
        try:
            settings_wait.until(performance_ready)
        except Exception:
            print("Performance status at failure:",json.dumps(performance_status(driver)),flush=True)
            raise
        assert driver.execute_script("""return document.getElementById('tls_resolveLRUMax').closest('section').id==='performance_sec' &&
            document.getElementById('diag_v2_mode').closest('section').id==='info_sec';""")
        report["checks"].append({"name":"experimental_optimizations_collapsed_lazy_status","status":"passed"})
        driver.get(f"moz-extension://{extension_uuid}/options.html#performance")
        settings_wait.until(lambda d:d.execute_script("return typeof cfg !== 'undefined' && cfg && cfg.hz && typeof cfg.hz.adaptiveHover === 'boolean'"))
        assert not driver.find_element(By.ID,"hz_adaptiveHover").is_selected(), "Adaptive must default off"
        for enabled in (True,False):
            driver.execute_script("""const e=document.getElementById('hz_adaptiveHover');
                if(e.checked!==arguments[0])e.click();""",enabled)
            settings_wait.until(EC.element_to_be_clickable((By.ID,"save_button"))).click()
            def stored(d):
                return d.execute_async_script("""const done=arguments[arguments.length-1], expected=arguments[0];
                    browser.storage.local.get("hz").then(x=>done(!!x.hz&&JSON.parse(x.hz).adaptiveHover===expected),()=>done(false));""",enabled)
            settings_wait.until(stored)
            driver.refresh()
            settings_wait.until(lambda d:d.execute_script("return typeof cfg !== 'undefined' && cfg && cfg.hz && cfg.hz.adaptiveHover === arguments[0] && document.getElementById('hz_adaptiveHover').checked === arguments[0]",enabled))
        report["checks"].append({"name":"adaptive_hover_setting_default_off_save_reload","status":"passed"})
        driver.get(f"moz-extension://{extension_uuid}/options.html#sieve")
        wait = WebDriverWait(driver, 25)
        wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "#sieve_recovery_panel summary")))
        # Seed distinct real saved rulesets through the same background save
        # path used by the settings UI, and wait for storage plus runtime state.
        driver.set_script_timeout(30)
        seeded = driver.execute_async_script("""
            const done = arguments[arguments.length - 1];
            (async () => {
                const read = async () => {
                    const x = await browser.storage.local.get("sieve");
                    return x.sieve ? JSON.parse(x.sieve) : null;
                };
                const original = await read();
                if (!original || !Object.keys(original).length) throw Error("Missing initial sieve");
                const candidate = {...original, CI_Recovery_Fixture:{link:"^ci-recovery\\\\.invalid/",to:"$&"}};
                // The legacy savePrefs command does not send an acknowledgment.
                browser.runtime.sendMessage({cmd:"savePrefs",prefs:{sieve:candidate}}).catch(()=>{});
                for(let i=0;i<100;i++){
                    const current=await read();
                    const data=await browser.storage.local.get("sieve_backup_history");
                    if(current && current.CI_Recovery_Fixture && data.sieve_backup_history){
                        const history=JSON.parse(data.sieve_backup_history);
                        if(history.length && JSON.stringify(history[0].sieve)===JSON.stringify(original)){
                            done({ok:true,originalCount:Object.keys(original).length,candidateCount:Object.keys(candidate).length});
                            return;
                        }
                    }
                    await new Promise(r=>setTimeout(r,100));
                }
                throw Error("Candidate or recovery snapshot not saved");
            })().catch(e=>done({ok:false,error:String(e)}));
        """)
        assert seeded.get("ok"), seeded
        driver.find_element(By.CSS_SELECTOR,"#sieve_recovery_panel summary").click()
        wait.until(lambda d: str(seeded["candidateCount"])+" saved rules" in d.find_element(By.ID,"sieve_recovery_summary").text)
        restore = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR,"#sieve_recovery_list button")))
        restore.click()
        wait.until(EC.alert_is_present()).dismiss()
        # Cancelling must leave the saved candidate unchanged.
        assert driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            browser.storage.local.get("sieve").then(x=>done(!!JSON.parse(x.sieve).CI_Recovery_Fixture),()=>done(false));
        """)
        report["checks"].append({"name":"recovery_cancel_preserves_candidate","status":"passed"})
        driver.execute_script('window.__ciBeforeRecoveryReload = true')
        restore.click()
        wait.until(EC.alert_is_present()).accept()
        alert = wait.until(EC.alert_is_present())
        assert "Sieve restored" in alert.text, alert.text
        alert.accept()
        # Firefox can report a dead object instead of a stale element when
        # the extension page reloads. Wait for the new document using a
        # scalar marker, never a WebElement from the destroyed document.
        def new_recovery_document(d):
            try:
                return d.execute_script("""
                    return document.readyState === "complete" &&
                        !window.__ciBeforeRecoveryReload &&
                        !!document.querySelector("#sieve_recovery_panel") &&
                        document.querySelector("#sieve_recovery_panel").recoveryReady === true;
                """)
            except WebDriverException as exc:
                if "dead object" in str(exc).lower() or "document" in str(exc).lower():
                    return False
                raise
        wait.until(new_recovery_document)
        wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR,"#sieve_recovery_panel summary"))).click()
        wait.until(lambda d: str(seeded["originalCount"])+" saved rules" in d.find_element(By.ID,"sieve_recovery_summary").text)
        restored = driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            browser.storage.local.get(["sieve","sieve_backup_history"]).then(x=>{
                const active=JSON.parse(x.sieve), history=JSON.parse(x.sieve_backup_history);
                done(!active.CI_Recovery_Fixture && !!history[0].sieve.CI_Recovery_Fixture);
            },()=>done(false));
        """)
        assert restored, "Restore did not preserve undo snapshot"
        report["checks"].append({"name":"recovery_restore_and_undo_snapshot","status":"passed"})
        driver.save_screenshot(str(reports / "sieve-recovery.png"))
        # Exercise the recovery export endpoint and the actual Export control.
        export_result = driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            (async()=>{
                const before=await browser.storage.local.get(["sieve","sieve_backup_history"]);
                const listed=await browser.runtime.sendMessage({cmd:"sieve_recovery_list"});
                const item=listed.backups[0];
                const result=await browser.runtime.sendMessage({cmd:"sieve_recovery_export",index:item.index,at:item.at,count:item.count});
                const after=await browser.storage.local.get(["sieve","sieve_backup_history"]);
                done({ok:!!result.ok && !!result.snapshot.sieve.CI_Recovery_Fixture &&
                    JSON.stringify(before)===JSON.stringify(after)});
            })().catch(e=>done({ok:false,error:String(e)}));
        """)
        assert export_result.get("ok"), export_result
        # Capture the exact JSON passed to the existing download helper.
        # This checks the UI serialization, not OS-level file downloading.
        driver.execute_script("""
            window.__ciExport=null;
            window.download=function(data,name){window.__ciExport={data,name};};
        """)
        wait.until(EC.element_to_be_clickable((By.XPATH,"//*[@id='sieve_recovery_list']//button[text()='Export']"))).click()
        wait.until(lambda d: d.execute_script("return !!window.__ciExport"))
        exported=driver.execute_script("return window.__ciExport")
        assert "CI_Recovery_Fixture" in json.loads(exported["data"]), exported["name"]
        assert exported["name"].endswith(".json")
        report["checks"].append({"name":"recovery_export_json_read_only","status":"passed"})
        # Populate six distinct snapshots via normal queued saves; confirm
        # each write finishes before sending the next and measure real storage.
        qualification=driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            (async()=>{
                const initial=await browser.storage.local.get("sieve");
                const base=JSON.parse(initial.sieve);
                for(let n=0;n<6;n++){
                    const next={...base,CI_Qualification:{link:"ci-qualification-"+n,to:"$&"}};
                    browser.runtime.sendMessage({cmd:"savePrefs",prefs:{sieve:next,modlist:["CI_Qualification"]}}).catch(()=>{});
                    let saved=false;
                    for(let i=0;i<100;i++){
                        const x=await browser.storage.local.get(["sieve","modlist"]);
                        if(JSON.parse(x.sieve).CI_Qualification?.link==="ci-qualification-"+n &&
                           JSON.parse(x.modlist).includes("CI_Qualification")){saved=true;break;}
                        await new Promise(r=>setTimeout(r,100));
                    }
                    if(!saved) throw Error("Save not persisted: "+n);
                }
                const data=await browser.storage.local.get(["sieve","modlist","sieve_backup","sieve_backup_history"]);
                const history=JSON.parse(data.sieve_backup_history);
                const bytes=new TextEncoder().encode(JSON.stringify(data)).length;
                const order=history.map(x=>x.sieve.CI_Qualification?.link);
                if(history.length!==5 || JSON.stringify(order)!==JSON.stringify([4,3,2,1,0].map(n=>"ci-qualification-"+n)))
                    throw Error("Unexpected retention order: "+JSON.stringify(order));
                if(!history.every(x=>x.modlist?.includes("CI_Qualification"))) throw Error("Missing protected rule metadata");
                if(JSON.stringify(JSON.parse(data.sieve_backup))!==JSON.stringify(history[0])) throw Error("Legacy backup mismatch");
                done({ok:true,historyCount:history.length,serializedBytes:bytes});
            })().catch(e=>done({ok:false,error:String(e)}));
        """)
        assert qualification.get("ok"), qualification
        report["checks"].append({"name":"recovery_five_snapshot_retention","status":"passed","serializedBytes":qualification["serializedBytes"]})
        # Restore a snapshot with a distinct protected-rule list, and verify
        # both stored rule content and historical metadata.
        metadata=driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            (async()=>{
                const data=await browser.storage.local.get("sieve");
                const current=JSON.parse(data.sieve);
                const candidate={...current,CI_Metadata:{link:"ci-meta",to:"$&"}};
                browser.runtime.sendMessage({cmd:"savePrefs",prefs:{sieve:candidate,modlist:["CI_Metadata"]}}).catch(()=>{});
                for(let i=0;i<100;i++){
                    const x=await browser.storage.local.get(["sieve","modlist"]);
                    if(JSON.parse(x.sieve).CI_Metadata && JSON.parse(x.modlist).includes("CI_Metadata"))break;
                    if(i===99)throw Error("Metadata candidate not saved");
                    await new Promise(r=>setTimeout(r,100));
                }
                const listed=await browser.runtime.sendMessage({cmd:"sieve_recovery_list"});
                const item=listed.backups[0];
                const result=await browser.runtime.sendMessage({cmd:"sieve_recovery_restore",index:item.index,at:item.at,count:item.count});
                const after=await browser.storage.local.get(["sieve","modlist","sieve_backup_history"]);
                const restored=JSON.parse(after.sieve), mods=JSON.parse(after.modlist), undo=JSON.parse(after.sieve_backup_history)[0];
                done({ok:!!result.ok && !restored.CI_Metadata && restored.CI_Qualification.link==="ci-qualification-5" &&
                    JSON.stringify(mods)===JSON.stringify(["CI_Qualification"]) &&
                    !!undo.sieve.CI_Metadata && JSON.stringify(undo.modlist)===JSON.stringify(["CI_Metadata"])});
            })().catch(e=>done({ok:false,error:String(e)}));
        """)
        assert metadata.get("ok"), metadata
        report["checks"].append({"name":"recovery_protected_metadata_restore","status":"passed"})
        # Real local gallery, resolved by the installed extension's Sieve path.
        # Run last because the fixture deliberately changes temporary preferences.
        for n, size in enumerate([(1600,1000),(800,1200),(1200,700)],1):
            Image.new('RGB',size,(40*n,80,160)).save(root / f'gallery-{n}.jpg')
        (root / 'gallery.html').write_text('<!doctype html><body style="padding:24px"><a id="gallery-target" href="ci-gallery-album"><img src="thumb.jpg" width="160" height="100"></a><div id="away" style="position:fixed;right:0;top:0;width:16px;height:16px">Away</div></body>',encoding='utf-8')
        (root / "ci-gallery-album").write_text("Local gallery resolver fixture",encoding="utf-8")
        fixture=driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            (async()=>{
                const data=await browser.storage.local.get(["hz","sieve"]);
                const hz=JSON.parse(data.hz);
                Object.assign(hz,{popupLayout:"gallery",pileCycle:false,placement:2,delay:100,capText:true});
                const sieve={CI_Gallery:{link:"127[.]0[.]0[.]1:[0-9]+/ci-gallery-album$",url:"$&",
                    res:":\\nreturn [1,2,3].map(n=>[location.origin+'/gallery-'+n+'.jpg','Fixture '+n]);"},CI_Video:{link:"(127[.]0[.]0[.]1:[0-9]+/)ci-video$",to:"$1fixture.webm"},CI_Image:{link:"(127[.]0[.]0[.]1:[0-9]+/)original[.]jpg$",to:"$1original.jpg"}};
                browser.runtime.sendMessage({cmd:"savePrefs",prefs:{hz,sieve}}).catch(()=>{});
                for(let i=0;i<100;i++){
                    const current=await browser.storage.local.get(["hz","sieve"]);
                    if(JSON.parse(current.hz).popupLayout==="gallery" && JSON.parse(current.sieve).CI_Gallery && JSON.parse(current.sieve).CI_Video)return {ok:true};
                    await new Promise(r=>setTimeout(r,100));
                }
                return {ok:false,error:"Gallery fixture did not persist"};
            })().then(done,e=>done({ok:false,error:String(e)}));""")
        assert fixture.get("ok"),fixture
        gallery_url=f"http://127.0.0.1:{server.server_port}/gallery.html"
        geometry=[]
        for width,height in [(1280,900),(600,500)]:
            driver.set_window_size(width,height)
            driver.get(gallery_url+"?size="+str(width))
            ActionChains(driver).move_to_element(driver.find_element(By.ID,"gallery-target")).perform()
            counter=WebDriverWait(driver,20).until(EC.visibility_of_element_located((By.CSS_SELECTOR,".imagus-gallery-counter")))
            settings_wait.until(lambda d:counter.text=="1 / 3")
            def gallery_geometry(d):
                return d.execute_script("""const panel=document.querySelector('.imagus-popup-controls');
                    const media=Array.from(document.images).find(i=>i.src.endsWith('/gallery-1.jpg')&&i.naturalWidth===1600&&i.getBoundingClientRect().width>100&&i.checkVisibility());
                    if(!panel||!media)return null;
                    const p=panel.getBoundingClientRect(),m=media.getBoundingClientRect();
                    return {panelTop:p.top,mediaBottom:m.bottom,panelBottom:p.bottom,viewport:innerHeight,
                        panelLeft:p.left,panelRight:p.right,viewportWidth:innerWidth};""")
            measured=settings_wait.until(gallery_geometry)
            assert measured["mediaBottom"]<=measured["panelTop"]+1,measured
            assert measured["panelBottom"]<=measured["viewport"]+1 and measured["panelRight"]<=measured["viewportWidth"]+1,measured
            assert measured["panelTop"]-measured["mediaBottom"]<=40, measured
            geometry.append(measured)
            action_menu=driver.find_element(By.CSS_SELECTOR,".imagus-media-actions")
            action_toggle=driver.find_element(By.CSS_SELECTOR,'button[aria-label="Media actions"]')
            assert not action_menu.is_displayed()
            ActionChains(driver).move_to_element(action_toggle).click().perform()
            settings_wait.until(lambda d:action_menu.is_displayed())
            assert action_toggle.get_attribute("aria-expanded")=="true"
            assert driver.find_element(By.CSS_SELECTOR,'.imagus-media-actions button[data-action="pin"]').is_displayed()
            next_button=driver.find_element(By.CSS_SELECTOR,'.imagus-popup-controls button[data-action="next"]')
            ActionChains(driver).move_to_element(next_button).pause(0.35).perform()
            assert action_menu.is_displayed(), "Menu collapsed when leaving launcher"
            ActionChains(driver).move_to_element(action_toggle).click().perform()
            settings_wait.until(lambda d:not action_menu.is_displayed())
            ActionChains(driver).move_to_element(next_button).click().perform()
            settings_wait.until(lambda d:d.find_element(By.CSS_SELECTOR,".imagus-gallery-counter").text=="2 / 3")
            settings_wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.src.endsWith('/gallery-2.jpg')&&i.naturalWidth===800&&i.checkVisibility())"))
            select_mode=driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="mode"]')
            ActionChains(driver).move_to_element(select_mode).click().perform()
            first=driver.find_element(By.CSS_SELECTOR,'button[data-gallery-index="1"]')
            driver.execute_script("arguments[0].scrollIntoView({block:'nearest',inline:'nearest'})",first)
            ActionChains(driver).move_to_element(first).click().perform()
            assert first.get_attribute("aria-pressed")=="true"
            assert select_mode == driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="mode"]'), "Selection mode control should retain DOM identity"
            assert driver.find_element(By.CSS_SELECTOR,".imagus-gallery-counter").text=="2 / 3"
            all_button=driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="all"]')
            driver.execute_script("arguments[0].scrollIntoView({block:'nearest',inline:'nearest'})",all_button)
            ActionChains(driver).move_to_element(all_button).click().perform()
            assert driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="download"]').text=="Download 3"
            assert all_button == driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="all"]'), "Select all control should retain DOM identity"
            clear=driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="clear"]')
            driver.execute_script("arguments[0].scrollIntoView({block:'nearest',inline:'nearest'})",clear)
            ActionChains(driver).move_to_element(clear).click().perform()
            assert not driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="download"]').is_enabled()
            select_mode=driver.find_element(By.CSS_SELECTOR,'button[data-gallery-select="mode"]')
            driver.execute_script("arguments[0].scrollIntoView({block:'nearest',inline:'nearest'})",select_mode)
            ActionChains(driver).move_to_element(select_mode).click().perform()
            third=driver.find_element(By.CSS_SELECTOR,'button[data-gallery-index="3"]')
            ActionChains(driver).move_to_element(third).click().perform()
            settings_wait.until(lambda d:d.find_element(By.CSS_SELECTOR,".imagus-gallery-counter").text=="3 / 3")
            settings_wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.src.endsWith('/gallery-3.jpg')&&i.naturalWidth===1200&&i.checkVisibility())"))
            # Wide, shorter final image must not leave a large empty footer gap.
            def final_gap(d):
                return d.execute_script("""const panel=document.querySelector('.imagus-popup-controls');
                    const media=Array.from(document.images).find(i=>i.src.endsWith('/gallery-3.jpg')&&i.naturalWidth===1200&&i.checkVisibility()&&i.getBoundingClientRect().width>100);
                    if(!panel||!media)return null;
                    return {gap:panel.getBoundingClientRect().top-media.getBoundingClientRect().bottom,bottom:panel.getBoundingClientRect().bottom,viewport:innerHeight};""")
            gap=settings_wait.until(final_gap)
            assert -1<=gap["gap"]<=40 and gap["bottom"]<=gap["viewport"]+1,gap
            away=driver.find_element(By.ID,"away")
            assert driver.execute_script("const r=arguments[0].getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===arguments[0]",away), "Dismissal fixture is obscured"
            ActionChains(driver).move_to_element(away).perform()
            settings_wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR,".imagus-gallery-counter")))
        report["checks"].append({"name":"gallery_real_hover_dock_navigation","status":"passed","geometry":geometry})
        # Standalone video fixture: use a local video generated by Firefox's
        # MediaRecorder (no external media or build dependency).
        driver.get(gallery_url)
        driver.set_script_timeout(30)
        video_data=driver.execute_async_script("""
            const done=arguments[arguments.length-1];
            const canvas=document.createElement('canvas');
            canvas.width=320;canvas.height=180;
            const ctx=canvas.getContext('2d'),stream=canvas.captureStream(12);
            const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});
            const chunks=[];
            recorder.ondataavailable=e=>chunks.push(e.data);
            recorder.onstop=()=>{stream.getTracks().forEach(t=>t.stop());const reader=new FileReader();
                reader.onload=()=>done(reader.result);reader.readAsDataURL(new Blob(chunks,{type:'video/webm'}));};
            let n=0;recorder.start();
            const timer=setInterval(()=>{ctx.fillStyle=n++%2?'#446688':'#884466';ctx.fillRect(0,0,320,180);
                if(n>=30){clearInterval(timer);recorder.stop();}},85);
        """)
        import base64
        (root / "fixture.webm").write_bytes(base64.b64decode(video_data.split(",",1)[1]))
        (root / "video.html").write_text('<!doctype html><body style="padding:24px"><a id="video-target" href="ci-video"><img src="thumb.jpg" width="160" height="100" alt="Video fixture"></a><div id="away" style="position:fixed;right:0;top:0;width:16px;height:16px">Away</div></body>',encoding="utf-8")
        driver.set_window_size(1280,900)
        driver.get(f"http://127.0.0.1:{server.server_port}/video.html")
        ActionChains(driver).move_to_element(driver.find_element(By.ID,"video-target")).perform()
        video=WebDriverWait(driver,20).until(lambda d:d.execute_script("return Array.from(document.querySelectorAll('video')).find(v=>v.src.endsWith('/fixture.webm')&&v.readyState>=2&&v.checkVisibility())"))
        toggle=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'button[aria-label="Media actions"]')))
        assert not driver.find_element(By.CSS_SELECTOR,".imagus-media-actions").is_displayed()
        standalone=driver.execute_script("""const root=document.querySelector('.imagus-popup-controls');
            const launcher=document.querySelector('.imagus-corner-actions button');
            return {height:root.getBoundingClientRect().height, background:getComputedStyle(root).backgroundColor,
                hit:getComputedStyle(root).pointerEvents, icon:!!launcher.querySelector('svg'),
                shape:getComputedStyle(launcher).borderRadius};""")
        assert standalone["height"]==0 and standalone["background"]=="rgba(0, 0, 0, 0)" and standalone["hit"]=="none",standalone
        assert standalone["icon"] and standalone["shape"]=="50%",standalone
        # Check the playback surface with the menu closed: on a small player
        # the expanded menu intentionally covers part of the video.
        def video_hit(d):
            return d.execute_script("""const v=arguments[0],r=v.getBoundingClientRect(),c=getComputedStyle(v);
                const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                return {ok:(hit===v || v.contains(hit)) && c.pointerEvents==='auto'
                    && c.cursor!=='move' && c.cursor!=='crosshair',
                    hit:hit?{tag:hit.tagName,cls:String(hit.className)}:null,
                    pointer:c.pointerEvents,cursor:c.cursor,rect:[r.x,r.y,r.width,r.height]};""",video)
        try:
            settings_wait.until(lambda d:video_hit(d)["ok"])
        except Exception:
            raise AssertionError("Video playback hit diagnostics: "+json.dumps(video_hit(driver)))
        ActionChains(driver).move_to_element(toggle).click().perform()
        pin=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-media-actions button[data-action="pin"]')))
        assert not driver.find_elements(By.CSS_SELECTOR,'.imagus-media-actions button[data-action="close"]')
        for action in ["zoomOut","zoomIn","fit","pan"]:
            assert not driver.find_element(By.CSS_SELECTOR,'.imagus-media-actions button[data-action="'+action+'"]').is_displayed(),action
        driver.execute_script("arguments[0].dataset.ciPlayer='original';",video)
        ActionChains(driver).move_to_element(pin).click().perform()
        # Independent card must exist immediately, before any mouse movement.
        card=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-pinned-card[data-pin-media="video"]')))
        ActionChains(driver).move_to_element(driver.find_element(By.ID,"away")).perform()
        assert driver.execute_script("return arguments[0].contains(arguments[1])&&arguments[1].controls&&arguments[1].src.endsWith('/fixture.webm')",card,video)
        assert driver.execute_script("return document.querySelector('[data-pinned=true]')===null")
        assert driver.execute_script("return arguments[0].querySelector('video[data-ci-player=original]')===arguments[1]",card,video)
        # Preview another image while the detached original video remains alive.
        driver.execute_script("""const a=document.createElement('a');a.id='ci-other-preview';a.href='/original.jpg';a.style.cssText='position:fixed;left:8px;bottom:8px';const img=document.createElement('img');img.src='/thumb.jpg';img.width=80;a.appendChild(img);document.body.appendChild(a);""")
        ActionChains(driver).move_to_element(driver.find_element(By.ID,"ci-other-preview")).perform()
        settings_wait.until(lambda d:d.execute_script("return Array.from(document.images).some(i=>i.src.endsWith('/original.jpg')&&i.naturalWidth>0&&i.checkVisibility())"))
        assert driver.execute_script("return arguments[0].isConnected&&arguments[0].src.endsWith('/fixture.webm')",video)
        # The active preview has a higher stacking order than pinned cards.
        # Dismiss it before testing the underlying player's close control.
        ActionChains(driver).move_to_element(driver.find_element(By.ID,"away")).perform()
        settings_wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR,'button[aria-label="Media actions"]')))
        close_video=card.find_element(By.CSS_SELECTOR,'button[aria-label="Close pinned video"]')
        def close_hit(d):
            return d.execute_script("""const b=arguments[0],r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
                const describe=e=>{const c=getComputedStyle(e),q=e.getBoundingClientRect();return {tag:e.tagName,id:e.id,cls:String(e.className),z:c.zIndex,display:c.display,visibility:c.visibility,opacity:c.opacity,pointer:c.pointerEvents,rect:[q.x,q.y,q.width,q.height]};};
                const hit=document.elementFromPoint(x,y);
                return {ok:!!hit&&b.contains(hit),button:describe(b),card:describe(b.parentElement),viewport:[innerWidth,innerHeight],stack:document.elementsFromPoint(x,y).slice(0,8).map(describe)};""",close_video)
        # The launcher can become hidden before the foreground popup's fade
        # and reset finish. Wait for genuine pointer accessibility.
        try:
            settings_wait.until(lambda d:close_hit(d)["ok"])
        except Exception:
            raise AssertionError("Pinned video close hit diagnostics: "+json.dumps(close_hit(driver)))
        ActionChains(driver).move_to_element(close_video).click().perform()
        settings_wait.until(EC.staleness_of(card))
        report["checks"].append({"name":"video_independent_original_player_pin","status":"passed"})
        driver.get(f"http://127.0.0.1:{server.server_port}/index.html")
        # The isolated Sieve set retains a dedicated direct image rule below.
        ActionChains(driver).move_to_element(driver.find_element(By.CSS_SELECTOR,"#target img")).perform()
        settings_wait.until(lambda d:d.execute_script(visible))
        toggle=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'button[aria-label="Media actions"]')))
        assert driver.execute_script("return document.querySelector('.imagus-popup-controls').getBoundingClientRect().height===0")
        ActionChains(driver).move_to_element(toggle).click().perform()
        settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-media-actions button[data-action="fit"]')))
        assert driver.execute_script("return getComputedStyle(document.querySelector('.imagus-media-actions')).display==='grid'")
        report["checks"].append({"name":"standalone_image_footerless_corner_actions","status":"passed"})
        # Pin the decoded image, then leave its hover target to snapshot it.
        pin=driver.find_element(By.CSS_SELECTOR,'.imagus-media-actions button[data-action="pin"]')
        ActionChains(driver).move_to_element(pin).click().perform()
        settings_wait.until(lambda d:d.execute_script("return !!document.querySelector('[data-pinned=true]')"))
        ActionChains(driver).move_to_element(driver.find_element(By.CSS_SELECTOR,"#target img")).move_by_offset(0,0).perform()
        # A synthetic mouseover on a distinct page element exercises the
        # existing snapshot transition without relying on screen coordinates.
        driver.execute_script("""const t=document.createElement('div');t.id='ci-pin-away';
            t.style.cssText='position:fixed;right:0;bottom:0;width:12px;height:12px;z-index:2147483647';document.body.appendChild(t);""")
        ActionChains(driver).move_to_element(driver.find_element(By.ID,"ci-pin-away")).perform()
        card=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-pinned-card')))
        resize=card.find_element(By.CSS_SELECTOR,'.imagus-pinned-resize')
        before=card.rect
        ActionChains(driver).move_to_element(resize).click_and_hold().move_by_offset(-35,-25).release().perform()
        settings_wait.until(lambda d:card.rect["width"]<before["width"])
        after=card.rect
        assert abs(after["width"]/after["height"]-before["width"]/before["height"])<0.05,(before,after)
        assert after["x"]>=0 and after["y"]>=0,after
        report["checks"].append({"name":"pinned_image_resize_grip","status":"passed"})
        launcher=card.find_element(By.CSS_SELECTOR,'.imagus-pinned-card-toggle')
        menu=card.find_element(By.CSS_SELECTOR,'.imagus-pinned-card-controls')
        assert not menu.is_displayed()
        assert launcher.get_attribute("aria-expanded")=="false"
        ActionChains(driver).move_to_element(launcher).click().perform()
        settings_wait.until(lambda d:menu.is_displayed())
        assert launcher.get_attribute("aria-expanded")=="true"
        fit=menu.find_element(By.CSS_SELECTOR,'button[data-action="fit"]')
        ActionChains(driver).move_to_element(fit).click().perform()
        assert card.is_displayed()
        ActionChains(driver).move_to_element(launcher).click().perform()
        assert not menu.is_displayed()
        ActionChains(driver).move_to_element(card.find_element(By.CSS_SELECTOR,'button[aria-label="Close pinned image"]')).click().perform()
        settings_wait.until(EC.staleness_of(card))
        report["checks"].append({"name":"pinned_image_collapsible_actions","status":"passed"})
        # Exercise the actual content-script observer and pointer routing with a
        # local DOM reproduction of the community Video.js overlay. No remote
        # player scripts or Reddit network dependencies are needed.
        driver.get(f"http://127.0.0.1:{server.server_port}/index.html")
        ActionChains(driver).move_to_element(driver.find_element(By.CSS_SELECTOR,"#target img")).perform()
        settings_wait.until(lambda d:d.execute_script(visible))
        driver.execute_script("""const ctl=document.querySelector('.imagus-video-chrome');
            const host=ctl.parentElement;
            const overlay=document.createElement('div');
            overlay.id='imagus-extension';overlay.className='imagus-videojs';
            overlay.style.cssText='position:absolute;inset:0;z-index:1;pointer-events:none';
            const video=document.createElement('video');video.className='vjs-tech';
            video.src='/fixture.webm';video.controls=true;video.muted=true;
            video.style.cssText='width:100%;height:100%;pointer-events:none !important';
            overlay.appendChild(video);host.appendChild(overlay);
            const probe=document.createElement('button');probe.id='ci-video-control';
            probe.textContent='Playback control';probe.style.cssText='position:absolute;bottom:8px;left:8px;z-index:2;pointer-events:auto';
            probe.addEventListener('click',()=>{probe.dataset.clicked='yes';video.pause();});
            overlay.appendChild(probe);""")
        legacy=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,"#imagus-extension.imagus-videojs")))
        tech=legacy.find_element(By.CSS_SELECTOR,"video.vjs-tech")
        settings_wait.until(lambda d:d.execute_script("return getComputedStyle(arguments[0]).pointerEvents==='auto' && arguments[0].readyState>=2",tech))
        toggle=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'button[aria-label="Media actions"]')))
        ActionChains(driver).move_to_element(toggle).click().perform()
        pin=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-media-actions button[data-action="pin"]')))
        ActionChains(driver).move_to_element(pin).click().perform()
        settings_wait.until(lambda d:d.execute_script("return !!document.querySelector('[data-pinned=true] #imagus-extension')"))
        close=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-video-chrome button[aria-label="Close video preview"]')))
        grip=settings_wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR,'.imagus-video-chrome button[aria-label="Move pinned video"]')))
        probe=legacy.find_element(By.ID,"ci-video-control")
        ActionChains(driver).move_to_element(probe).click().perform()
        assert probe.get_attribute("data-clicked")=="yes", "Legacy player control did not receive a real click"
        assert driver.execute_script("return document.querySelector('[data-pinned=true] #imagus-extension video')===arguments[0]",tech)
        assert driver.execute_script("return !document.querySelector('.imagus-pinned-card')"), "Legacy player was detached as an image"
        ActionChains(driver).move_to_element(close).click().perform()
        settings_wait.until(lambda d:d.execute_script("return !document.querySelector('[data-pinned=true]')"))
        settings_wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR,'.imagus-video-chrome')))
        # Fixture owns this synthetic player; the community sieve normally
        # supplies its own removal hooks. Do not claim disposal qualification.
        driver.execute_script("const p=document.querySelector('#imagus-extension');if(p){p.querySelector('video').pause();p.remove();}")
        report["checks"].append({"name":"legacy_overlay_real_pointer_pin_and_close","status":"passed"})




        print("Recovery qualification:",json.dumps(report["checks"]),flush=True)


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
