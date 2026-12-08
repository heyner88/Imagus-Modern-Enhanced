"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const bg=fs.readFileSync(path.join(__dirname,"../js/background.js"),"utf8");
const content=fs.readFileSync(path.join(__dirname,"../includes/content.js"),"utf8");
const init=bg.slice(bg.indexOf("var resolveLRU ="),bg.indexOf("var RESOLVE_LRU_MAX"));
const helpers=bg.slice(bg.indexOf("var getResolveLRUMax = function"),bg.indexOf("var normalizeHashHex = function"));
const handler=bg.slice(bg.indexOf('case "resolve_cache":'),bg.indexOf('case "diag_v2_tabs":'));
function make(){
 const ctx=vm.createContext({prefs_:{tls:{resolveLRUMax:100}},diagInc(){}});
 vm.runInContext(init+helpers,ctx);
 return ctx;
}
const ctx=make(), old=ctx.getResolveCacheRevision();
function write(c,revision){
 c.origin={tab:{id:1,incognito:false},frameId:0,url:"https://fixture.invalid/page"};
 c.msg={cmd:"resolve_cache",url:"https://fixture.invalid",rule_id:7,cache:JSON.stringify("media"),cache_revision:revision};
 vm.runInContext("switch(msg.cmd){"+handler+"}",c);
}
write(ctx,old);
assert.equal(ctx.resolveLRU.size,1);
ctx.resolveCacheGeneration++;
ctx.resolveLRU.clear();
write(ctx,old);
assert.equal(ctx.resolveLRU.size,0);
write(ctx,undefined);
assert.equal(ctx.resolveLRU.size,0);
write(ctx,ctx.getResolveCacheRevision());
assert.equal(ctx.resolveLRU.size,1);
const restarted=make();
write(restarted,old);
assert.equal(restarted.resolveLRU.size,0);
assert.ok(bg.includes("cache_revision: getResolveCacheRevision()"));
assert.equal((content.match(/cache_revision: d\.cache_revision/g)||[]).length,2);
console.log("PASS: resolver cache revision and stale-write rejection");
