// Exercise actual production method bodies in an isolated Node VM.
 // This is a policy-level test, not a browser integration or heap benchmark.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const source = fs.readFileSync('includes/content.js','utf8');
function method(name,next) {
  const start = source.indexOf('        '+name+': function (');
  const end = source.indexOf('        '+next+': function (',start+1);
  assert(start>=0 && end>start, 'Missing method '+name);
  return source.slice(start,end);
}
function capacity(name) {
  const m=source.match(new RegExp(name+':\\s*(\\d+)'));
  assert(m, 'Missing capacity '+name);
  return Number(m[1]);
}
const ruleMax=capacity('ruleCandidateCacheMax');
const preloadMax=capacity('preloadUrlCacheMax');
assert.equal(ruleMax,256);
assert.equal(preloadMax,512);
let requests=0;
class Image { set src(value) { requests++; } }
const cfg={hz:{hiRes:false},sieve:[{link:/example\.test\/match/},{img:/\.jpg$/}]};
const PVI={
  ruleCandidateCache:new Map(),ruleCandidateCacheMax:ruleMax,
  preloadUrlCache:new Map(),preloadUrlCacheMax:preloadMax,
  perf:{enabled:true,ruleCandidateLookups:0,ruleCandidateCacheHits:0,ruleCandidateRules:0},
  httpPrepend:url=>'https:'+url
};
const context=vm.createContext({PVI,cfg,Image});
vm.runInContext('Object.assign(PVI,{'+method('convertSieveRegexes','getRuleCandidates')+
 method('getRuleCandidates','getLogicalParent')+method('_preload','preload')+'});',context);
const url=i=>'https://example.test/match/'+i+'.jpg';
for(let i=0;i<ruleMax;i++) PVI.getRuleCandidates(url(i));
assert.equal(PVI.ruleCandidateCache.size,ruleMax);
const initial=PVI.getRuleCandidates(url(0));
assert.equal(initial.length,1);
assert.equal(initial[0].index,0);
assert.equal(initial[0].linkMatched,true);
assert.equal(PVI.getRuleCandidates(url(0)),initial);
PVI.getRuleCandidates(url(ruleMax));
assert(PVI.ruleCandidateCache.has(url(0)));
assert(!PVI.ruleCandidateCache.has(url(1)));
assert.equal(PVI.ruleCandidateCache.size,ruleMax);
for(let i=0;i<preloadMax;i++) PVI._preload(url(i));
assert.equal(requests,preloadMax);
PVI._preload(url(0));
assert.equal(requests,preloadMax);
PVI._preload(url(preloadMax));
assert(!PVI.preloadUrlCache.has(url(0)), 'Preload policy is FIFO, not LRU');
assert(PVI.preloadUrlCache.has(url(1)));
PVI._preload(url(0));
assert.equal(requests,preloadMax+2);
assert(!PVI.preloadUrlCache.has(url(1)));
const checkpoints=[];
const start=performance.now();
for(let i=0;i<10000;i++){
  const key=url(i+10000);
  const a=PVI.getRuleCandidates(key);
  assert.equal(a.length,1);
  assert.equal(a[0].index,0);
  const hits=PVI.perf.ruleCandidateCacheHits;
  assert.equal(PVI.getRuleCandidates(key),a);
  assert.equal(PVI.perf.ruleCandidateCacheHits,hits+1);
  PVI._preload(key);
  const before=requests;
  PVI._preload(key);
  assert.equal(requests,before);
  assert.equal(PVI.ruleCandidateCache.size,ruleMax);
  assert.equal(PVI.preloadUrlCache.size,preloadMax);
  if((i+1)%1000===0) checkpoints.push({urls:i+1,ruleSize:PVI.ruleCandidateCache.size,preloadSize:PVI.preloadUrlCache.size,heapUsed:process.memoryUsage().heapUsed});
}
const before=requests;
PVI._preload('https://example.test/a.jpg?x=1&amp;y=2');
PVI._preload('https://example.test/a.jpg?x=1&y=2');
assert.equal(requests,before+1,'HTML entity normalization');
PVI._preload('//example.test/relative.jpg');
PVI._preload('https://example.test/relative.jpg');
assert.equal(requests,before+2,'Protocol normalization');
const miss='https://unmatched.test/none';
assert.equal(PVI.getRuleCandidates(miss).length,0);
const hitCount=PVI.perf.ruleCandidateCacheHits;
assert.equal(PVI.getRuleCandidates(miss).length,0);
assert.equal(PVI.perf.ruleCandidateCacheHits,hitCount+1);
cfg.sieve=[{link:'unmatched\\.test'}];
PVI.convertSieveRegexes();
assert.equal(PVI.ruleCandidateCache.size,0);
assert.equal(PVI.getRuleCandidates(miss).length,1);
// Exercise the actual first-match contract with instrumented rules.
let evaluations=0;
const tracked=(result)=>({test(){evaluations++;return result}});
cfg.sieve=[{link:tracked(false),img:tracked(true)},{link:tracked(true)}];
PVI.ruleCandidateCache.clear();
const first=PVI.getRuleCandidates('priority-test');
assert.equal(first.length,1);
assert.equal(first[0].index,0);
assert.equal(first[0].imgMatched,true);
assert.equal(evaluations,2);
assert.equal(PVI.getRuleCandidates('priority-test'),first);
assert.equal(evaluations,2);
cfg.sieve=[{link:tracked(true),img:tracked(true)},{link:tracked(true)}];
PVI.ruleCandidateCache.clear();
evaluations=0;
const link=PVI.getRuleCandidates('link-priority-test');
assert.equal(link[0].linkMatched,true);
assert.equal(link[0].imgMatched,false);
assert.equal(evaluations,1);
cfg.sieve=[{link:tracked(false)},{img:tracked(false)},{link:tracked(true)}];
PVI.ruleCandidateCache.clear();
evaluations=0;
assert.equal(PVI.getRuleCandidates('late-match')[0].index,2);
assert.equal(evaluations,3);
cfg.sieve=[{link:tracked(false)},{img:tracked(false)}];
PVI.ruleCandidateCache.clear();
evaluations=0;
assert.equal(PVI.getRuleCandidates('no-match').length,0);
assert.equal(evaluations,2);
assert.equal(PVI.getRuleCandidates('no-match').length,0);
assert.equal(evaluations,2);
const report={status:'passed',policy:{rule:'LRU',preload:'FIFO'},ruleMax,preloadMax,distinctStressUrls:10000,elapsedMs:performance.now()-start,requests,lookups:PVI.perf.ruleCandidateLookups,hits:PVI.perf.ruleCandidateCacheHits,checkpoints};
fs.mkdirSync('reports',{recursive:true});
fs.writeFileSync('reports/cache-policy.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
