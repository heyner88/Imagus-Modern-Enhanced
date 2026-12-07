"use strict";
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.resolve(__dirname,'..');
const errors=[];
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
function check(condition,desc){if(!condition) errors.push(desc);}
function exists(file){return fs.existsSync(path.join(root,file));}
function allFiles(folder){return fs.readdirSync(path.join(root,folder),{withFileTypes:true}).flatMap(e=>e.isDirectory()?allFiles(path.join(folder,e.name)):[path.join(folder,e.name)]);}
check(manifest.manifest_version===2,'expected MV2 baseline');
check(/^\d+\.\d+\.\d+$/.test(manifest.version),'version must be numeric');
for(const item of [manifest.background.page,manifest.options_ui.page,manifest.browser_action.default_popup,...Object.values(manifest.icons)]) check(exists(item),`manifest file missing: ${item}`);
for(const item of manifest.content_scripts||[]){for(const js of item.js||[])check(exists(js),`content script missing: ${js}`);for(const css of item.css||[])check(exists(css),`content css missing: ${css}`);}
for(const html of [manifest.background.page,manifest.options_ui.page,manifest.browser_action.default_popup]){
 const contents=fs.readFileSync(path.join(root,html),'utf8');
 for(const m of contents.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)=["']([^"']+)["']/g)){
  const asset=m[1];
  if(!/^(?:https?:|data:|\/\/|#)/.test(asset))check(exists(asset.replace(/^\.\//,'')),`HTML asset missing: ${html} -> ${asset}`);
 }
}
for(const file of allFiles('js').concat(allFiles('includes')).filter(f=>f.endsWith('.js'))){
 const result=cp.spawnSync(process.execPath,['--check',path.join(root,file)],{encoding:'utf8'});
 check(result.status===0,`JavaScript syntax: ${file}\n${result.stderr}`);
}
for(const [label,file] of [['original regression','tests/optimization-layer.test.js'],['extended regression','tests/optimization-layer-extended.test.js'],['video identity regression','tests/video-repeat-diagnostics.test.js'],['universal audit','tests/universal-audit.test.js'],['dev11 cancellation and image distribution','tests/cancellation-image-v11.test.js'],['dev12 hover switching and denominators','tests/hover-intent-v12.test.js']]){
 const result=cp.spawnSync(process.execPath,[path.join(root,file)],{encoding:'utf8'});
 process.stdout.write(result.stdout);
 check(result.status===0,`${label}: ${result.stderr}`);
}
if(errors.length){for(const error of errors) console.error('FAIL',error);process.exit(1);}
console.log('PASS: manifest references, HTML assets, JS syntax, and regression tests');
