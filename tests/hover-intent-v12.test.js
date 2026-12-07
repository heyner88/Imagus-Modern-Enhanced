'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const base=path.resolve(__dirname,'..'); const src=fs.readFileSync(path.join(base,'includes/content.js'),'utf8');
const start=src.indexOf('        // Media Load Profiler v1:');
const end=src.indexOf('        function updateUniversalPath(result)',start);
assert(start>0 && end>start);
const ctx={Number,Math,Object,JSON,mode:'hoverResponsive',idleOverride:true,cfg:{hz:{delayOnIdle:true}},
 win:{performance:{now:()=>1000,getEntriesByName:()=>[]}},
 PVI:{IMG:{naturalWidth:6000,naturalHeight:4000,src:'https://example.test/image.jpg'},VID:{},CNT:null},
 mediaSizeBuckets:{under1MP:0,'1to4MP':0,'4to12MP':0,'12MPPlus':0},
 hoverClasses:{fresh:{count:0,total:0},immediateOrUnmatched:{count:0}},
 hoverExperiments:{eligible:0,shortened:0,observed:0,excluded:{},noShorteningNeeded:0,configuredDelayTotalMs:0,appliedDelayTotalMs:0},pending:null};
ctx.PVI.CNT=ctx.PVI.IMG; vm.createContext(ctx);
vm.runInContext(src.slice(start,end)+'\nmediaStats=emptyMediaStats();mediaBucketTimings=emptyBucketTimings();cancellationAudit=emptyCancellationAudit();hoverSwitchAudit=emptyHoverSwitchAudit();',ctx);
vm.runInContext(`updateBucketTiming(mediaProfile(),{hoverClass:'fresh',setToReadyMs:95,loadToVisibleMs:100});
updateBucketTiming(mediaProfile(),{hoverClass:'fresh',setToReadyMs:650,loadToVisibleMs:660});
updateBucketTiming(mediaProfile(),{hoverClass:'fresh',loadToVisibleMs:700});
updateBucketTiming(mediaProfile(),{hoverClass:'immediateOrUnmatched',setToReadyMs:0,loadToVisibleMs:0});`,ctx);
const b=vm.runInContext('mediaSnapshot().imageBucketTimings["12MPPlus"]',ctx);
assert.equal(b.previews,4); assert.equal(b.freshSamples,3); assert.equal(b.freshReadySamples,2);
assert.equal(b.freshWithoutReadySamples,1); assert.equal(b.immediateOrUnmatchedSamples,1);
assert.equal(b.freshReadyAtLeast500Ms,1); assert.equal(b.freshReadyAtLeast500Pct,50);
assert.equal(b.avgFreshSetToReadyMs,372.5);
ctx.now=()=>1000;
vm.runInContext(`recordHoverSwitch({target:{id:1},at:900},{id:2});
recordHoverSwitch({target:{id:3},at:700},{id:4});
recordHoverSwitch({target:{id:5},at:300},{id:6});`,ctx);
const sw=vm.runInContext('mediaSnapshot().hoverSwitchAudit',ctx);
assert.equal(sw.switches,3); assert.equal(sw.under150Ms,1); assert.equal(sw.from150To499Ms,1);
assert.equal(sw.atLeast500Ms,1); assert.equal(sw.pendingAtSwitch,0);
assert.equal(sw.classification,'targetSwitchTimingProxyNotIntent');
assert(src.includes('recordHoverSwitch(hover, target)'));
assert(src.includes('mediaProfilerVersion: "media-v1.5"'));
assert(src.includes('hoverSwitchAudit = emptyHoverSwitchAudit(); since = Date.now()'));
console.log('PASS: dev12 target-switch timing and measured fresh-image denominators');
