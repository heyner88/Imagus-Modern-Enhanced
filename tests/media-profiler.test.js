"use strict";
const fs = require("node:fs"), assert = require("node:assert/strict"), vm = require("node:vm");
const src = fs.readFileSync(require("node:path").resolve(__dirname, "../includes/content.js"), "utf8");
const start = src.indexOf("        // Media Load Profiler v1:");
const end = src.indexOf("        function updateUniversalPath(result)", start);
assert(start > 0 && end > start);
const ctx = { Number, Math, Object, mediaStats: null, mode:"baseline",idleOverride:false,cfg:{hz:{delayOnIdle:true}}, hoverExperiments:{eligible:0,shortened:0,configuredDelayTotalMs:0,appliedDelayTotalMs:0},mediaSizeBuckets:{under1MP:0,"1to4MP":0,"4to12MP":0,"12MPPlus":0}, mediaBucketTimings:null, hoverClasses: { fresh: {count:0,total:0}, immediateOrUnmatched:{count:0} },
 PVI: { IMG: {naturalWidth:4000,naturalHeight:3000,src:"https://example.org/image.jpg"}, VID:{videoWidth:1920,videoHeight:1080}, CNT:null },
 win:{performance:{getEntriesByName:(name,type)=> [{duration:123.456,transferSize:6000,encodedBodySize:5800}]}} };
ctx.PVI.CNT=ctx.PVI.IMG;vm.createContext(ctx);
vm.runInContext(src.slice(start,end)+"\nmediaStats=emptyMediaStats();mediaBucketTimings=emptyBucketTimings();cancellationAudit=emptyCancellationAudit();hoverSwitchAudit=emptyHoverSwitchAudit();",ctx);
let p=vm.runInContext("mediaProfile()",ctx);
assert.equal(p.kind,"image");assert.equal(p.width,4000);assert.equal(p.height,3000);
assert.equal(p.transferBytes,6000);assert.equal(p.resourceDurationMs,123.46);
vm.runInContext("updateMediaStats(mediaProfile())",ctx);
assert.equal(vm.runInContext("mediaSnapshot().categories.image.avgMegapixels",ctx),12);
assert.equal(vm.runInContext("mediaSnapshot().categories.image.avgTransferBytes",ctx),6000);
ctx.PVI.CNT=ctx.PVI.VID;ctx.PVI.VID.src="blob:https://example.org/a";
p=vm.runInContext("mediaProfile()",ctx);
assert.equal(p.kind,"video");assert.equal(p.resourceTiming,"unavailable");
ctx.PVI.CNT=ctx.PVI.IMG;ctx.win.performance.getEntriesByName=()=>[{duration:1,transferSize:0,encodedBodySize:0}];
p=vm.runInContext("mediaProfile()",ctx);assert.equal(p.transferBytes,null);assert.equal(p.encodedBodyBytes,null);
assert(src.includes("mediaProfiler: mediaSnapshot()"));
assert(src.includes("result.hoverClass ="));
assert(src.includes("mediaStats = emptyMediaStats()"));
console.log("PASS: media profiler (13 assertions)");
