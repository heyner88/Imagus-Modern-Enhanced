'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path'),vm=require('node:vm');
const base=path.resolve(__dirname,'..');
const s=fs.readFileSync(path.join(base,'includes/content.js'),'utf8');
const bg=fs.readFileSync(path.join(base,'js/background.js'),'utf8');
const options=fs.readFileSync(path.join(base,'js/options.js'),'utf8');
const html=fs.readFileSync(path.join(base,'options.html'),'utf8');
assert(s.includes('mediaProfilerVersion: "media-v1.5"'));
assert(s.includes('idleOverride = requestedIdleOverride === true'));
assert(s.includes('idleOverride = false;'));
assert(s.includes('get idleOverrideActive()'));
assert(s.includes('cfg.hz.delayOnIdle && !PVI.diagV2.idleOverrideActive'));
assert(s.includes('!(PVI.diagV2 && PVI.diagV2.idleOverrideActive)'));
assert(s.includes('d.mode, d.idleOverride === true'));
assert(bg.includes('idleOverride: msg.action === "start" && msg.idleOverride === true'));
assert(options.includes('diag_v2_idle_override'));
assert(html.includes('id="diag_v2_idle_override"'));
const start=s.indexOf('        // Media Load Profiler v1:');
const end=s.indexOf('        function updateUniversalPath(result)',start);
const c={Number,Math,Object,mode:'hoverResponsive',idleOverride:true,cfg:{hz:{delayOnIdle:true}},
 PVI:{IMG:{naturalWidth:6000,naturalHeight:4000,src:'https://example.test/pic'},VID:{},CNT:null},
 win:{performance:{now:()=>5000,getEntriesByName:()=>[]}},hoverExperiments:{observed:0,eligible:0,shortened:0,excluded:{},configuredDelayTotalMs:0,appliedDelayTotalMs:0},hoverClasses:{fresh:{count:0,total:0},immediateOrUnmatched:{count:0}},
 mediaSizeBuckets:{under1MP:0,'1to4MP':0,'4to12MP':0,'12MPPlus':0}};
c.PVI.CNT=c.PVI.IMG;vm.createContext(c);vm.runInContext(s.slice(start,end)+'\nmediaStats=emptyMediaStats();mediaBucketTimings=emptyBucketTimings();cancellationAudit=emptyCancellationAudit();hoverSwitchAudit=emptyHoverSwitchAudit();',c);
vm.runInContext("updateBucketTiming(mediaProfile(),{hoverClass:'fresh',setToReadyMs:800,loadToVisibleMs:810});updateBucketTiming(mediaProfile(),{hoverClass:'immediateOrUnmatched',setToReadyMs:0,loadToVisibleMs:0});",c);
assert.equal(vm.runInContext('mediaSnapshot().imageBucketTimings["12MPPlus"].freshSamples',c),1);
assert.equal(vm.runInContext('mediaSnapshot().imageBucketTimings["12MPPlus"].immediateOrUnmatchedSamples',c),1);
assert.equal(vm.runInContext('mediaSnapshot().imageBucketTimings["12MPPlus"].avgFreshSetToReadyMs',c),800);
assert.equal(vm.runInContext('mediaSnapshot().hoverExperiment.idleOverrideEnabled',c),true);
console.log('PASS: dev10 explicit idle override and fresh image-bucket diagnostics (14 assertions)');
