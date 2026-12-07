'use strict';
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm'), assert=require('node:assert/strict');
const base=path.resolve(__dirname,'..');
const source=fs.readFileSync(path.join(base,'includes/content.js'),'utf8');
const start=source.indexOf('        // Media Load Profiler v1:');
const end=source.indexOf('        function updateUniversalPath(result)',start);
const cancelStart=source.indexOf('        function discard(reason) {',end);
const cancelEnd=source.indexOf('        function recordVisible() {',cancelStart);
assert(start>0 && end>start && cancelStart>end && cancelEnd>cancelStart);
const ctx={Number,Math,Object,JSON,mode:'hoverBalanced',idleOverride:true,cfg:{hz:{delayOnIdle:true}},
  win:{performance:{now:()=>1000,getEntriesByName:()=>[]}},
  PVI:{IMG:{naturalWidth:6000,naturalHeight:4000,src:'https://example.test/image.jpg'},VID:{},CNT:null},
  mediaSizeBuckets:{under1MP:0,'1to4MP':0,'4to12MP':0,'12MPPlus':0},
  hoverClasses:{fresh:{count:0,total:0},immediateOrUnmatched:{count:0}},
  hoverExperiments:{eligible:0,shortened:0,observed:0,excluded:{},noShorteningNeeded:0,configuredDelayTotalMs:0,appliedDelayTotalMs:0}};
ctx.PVI.CNT=ctx.PVI.IMG;
vm.createContext(ctx);
vm.runInContext(source.slice(start,end)+'\nmediaStats=emptyMediaStats();mediaBucketTimings=emptyBucketTimings();cancellationAudit=emptyCancellationAudit();hoverSwitchAudit=emptyHoverSwitchAudit();',ctx);
vm.runInContext(`updateBucketTiming(mediaProfile(), {hoverClass:'fresh',setToReadyMs:85,loadToVisibleMs:90});
updateBucketTiming(mediaProfile(), {hoverClass:'fresh',setToReadyMs:310,loadToVisibleMs:315});
updateBucketTiming(mediaProfile(), {hoverClass:'fresh',setToReadyMs:1300,loadToVisibleMs:1310});
updateBucketTiming(mediaProfile(), {hoverClass:'immediateOrUnmatched',setToReadyMs:0,loadToVisibleMs:0});`,ctx);
let bucket=vm.runInContext('mediaSnapshot().imageBucketTimings["12MPPlus"]',ctx);
assert.equal(bucket.freshSamples,3);
assert.equal(bucket.immediateOrUnmatchedSamples,1);
assert.equal(bucket.freshReadyHistogramMs.under100,1);
assert.equal(bucket.freshReadyHistogramMs.from250To499,1);
assert.equal(bucket.freshReadyHistogramMs.from1000To1999,1);
assert.equal(bucket.freshReadyOver1000Ms,1);
assert.equal(bucket.avgFreshSetToReadyMs,565);
ctx.now=()=>1000;
vm.runInContext(`recordCancellation({loadAt:950,hoverAt:900,setAt:null,readyAt:null},'replaced');
recordCancellation({loadAt:650,hoverAt:550,setAt:700,readyAt:null},'hidden');
recordCancellation({loadAt:100,hoverAt:null,setAt:200,readyAt:600},'reset');`,ctx);
const audit=vm.runInContext('mediaSnapshot().cancellationAudit',ctx);
assert.equal(audit.byReason.replaced,1);
assert.equal(audit.byReason.hidden,1);
assert.equal(audit.byReason.reset,1);
assert.equal(audit.byStage.resolvingOrSetup,1);
assert.equal(audit.byStage.mediaLoadingOrWaiting,1);
assert.equal(audit.byStage.readyAwaitingDisplay,1);
assert.equal(audit.afterLoadMs.under150,1);
assert.equal(audit.afterLoadMs.from150To499,1);
assert.equal(audit.afterLoadMs.atLeast500,1);
assert.equal(audit.afterHoverMs.observed,2);
assert.equal(audit.mediaTypeAtCancel.image,3);
assert.equal(audit.classification,'diagnosticProxyNotIntent');
assert(source.includes('recordCancellation(pending, reason)'));
assert(source.includes('cancellationAudit = emptyCancellationAudit(); hoverSwitchAudit = emptyHoverSwitchAudit(); since = Date.now()'));
assert(source.includes('mediaProfilerVersion: "media-v1.5"'));
assert(!source.includes('mediaProfilerVersion: "media-v1.3"'));
console.log('PASS: dev11 cancellation stage and fresh image readiness (23 assertions)');
