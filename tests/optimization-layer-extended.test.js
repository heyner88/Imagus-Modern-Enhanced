"use strict";
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'sieve_optimization.js'), 'utf8');
const sourceMatch = source.match(/var source = ("(?:[^"\\]|\\.)*");/);
const replacementMatch = source.match(/var replacement = ("(?:[^"\\]|\\.)*");/);
assert.ok(sourceMatch, 'original script must exist');
assert.ok(replacementMatch, 'optimized script must exist');
const original = JSON.parse(sourceMatch[1]);
const optimized = JSON.parse(replacementMatch[1]);

function createLayer(initial = {}) {
  const storage = new Map(Object.entries(initial));
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const context = vm.createContext({localStorage, Date, Object});
  vm.runInContext(source, context, {filename:'sieve_optimization.js'});
  return {layer: context.SieveOptimization, storage};
}
const checks = [];
function test(name, cb) { cb(); checks.push(name); console.log('PASS', name); }

test('original rule is preserved while runtime clone is optimized', () => {
  const {layer} = createLayer();
  const stored = {link:'reddit',res:original};
  const runtime = structuredClone(stored);
  assert.equal(layer.apply('REDDIT_post', runtime),runtime);
  assert.equal(runtime.res, optimized);
  assert.equal(stored.res, original);
  assert.equal(layer.info().status,'active');
});
test('changed upstream rule falls back without mutation', () => {
  const {layer} = createLayer();
  const rule={res:original+'\n// updated upstream'};
  layer.apply('REDDIT_post',rule);
  assert.equal(layer.info().status,'upstream-changed');
  assert.equal(rule.res,original+'\n// updated upstream');
});
test('already-customized rule is not re-patched', () => {
  const {layer} = createLayer();
  const rule={res:optimized};
  layer.apply('REDDIT_post',rule);
  assert.equal(layer.info().status,'already-customized');
  assert.equal(rule.res,optimized);
});
test('disabled overlay does not modify original', () => {
  const {layer,storage} = createLayer();
  layer.setEnabled(false);
  const rule={res:original};
  layer.apply('REDDIT_post',rule);
  assert.equal(layer.info().status,'disabled');
  assert.equal(rule.res,original);
  assert.equal(storage.get('imagusSieveOverlayEnabledV1'),'false');
});
test('disabled setting persists in a new context', () => {
  const {layer}=createLayer({'imagusSieveOverlayEnabledV1':'false'});
  const rule={res:original};
  layer.apply('REDDIT_post',rule);
  assert.equal(layer.info().enabled,false);
  assert.equal(rule.res,original);
});
test('only exact named rule is eligible', () => {
  const {layer}=createLayer();
  for (const name of ['REDDIT_video','REDDIT_POST','[EXT]','']) {
    const rule={res:original};
    layer.apply(name,rule);
    assert.equal(rule.res,original);
  }
});
test('missing, disabled, and malformed rules fall back safely', () => {
  const {layer}=createLayer();
  for (const rule of [null,undefined,{off:true,res:original},{res:123},{res:null}]) {
    layer.apply('REDDIT_post',rule);
    assert.equal(layer.info().status,'unavailable');
  }
});
test('rebuild statistics increment but contain no URLs', () => {
  const {layer}=createLayer();
  layer.rebuilt(); layer.rebuilt();
  assert.equal(layer.info().sessionStats.cacheRebuilds,2);
  assert.equal(JSON.stringify(layer.info()).includes('https://www.reddit.com/comments/'),false);
});
test('fast resolver remains an independent content setting', () => {
  const content=fs.readFileSync(path.join(__dirname,'..','includes','content.js'),'utf8');
  const bg=fs.readFileSync(path.join(__dirname,'..','js','background.js'),'utf8');
  assert.ok(content.includes('cfg.tls.fastResolverEnabled'));
  assert.ok(bg.includes('imagusFastResolverEnabledV2'));
  assert.ok(bg.includes('fastResolverEnabled: fastResolverEnabled'));
});
test('Sieve optimization module loads before background script', () => {
  const html=fs.readFileSync(path.join(__dirname,'..','background.html'),'utf8');
  assert.ok(html.indexOf('js/sieve_optimization.js')>=0);
  assert.ok(html.indexOf('js/sieve_optimization.js')<html.indexOf('js/background.js'));
});
console.log(`PASS: ${checks.length} extended regression scenarios`);
