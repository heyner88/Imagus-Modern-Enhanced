"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const bg = fs.readFileSync(path.join(__dirname,"../js/background.js"),"utf8");
const content = fs.readFileSync(path.join(__dirname,"../includes/content.js"),"utf8");
const cache = new Map();
const ctx = vm.createContext({resolveLRU:cache,prefs_:{tls:{resolveLRUMax:100}}});
vm.runInContext(bg.slice(bg.indexOf("var getResolveLRUMax = function"),bg.indexOf("var normalizeHashHex = function")),ctx);
const sender={tab:{id:1,incognito:false,cookieStoreId:"firefox-default"},frameId:0,url:"https://fixture.invalid/page"};
const scope=ctx.getResolveCacheScope(sender);
const key=(url,id)=>ctx.makeResolveCacheKey(url,id,scope);
const request = "https://fixture.invalid/api :id=123&quality=original";
const processed = "https://fixture.invalid/apiid=123&quality=original";
assert.notEqual(key(request,7),key(processed,7));
assert.notEqual(key(request,7),key(request,8));
assert.notEqual(key(request,7),key(request.replace("123","124"),7));
assert.notEqual(key(request,7),key("https://fixture.invalid/api",7));
assert.equal(key(undefined,7),null);
assert.equal(key("",7),null);
assert.equal(key(["https://fixture.invalid/api"],7),null);
assert.equal(key(request,undefined),null);
ctx.putResolveCache(key(request,7),"https://fixture.invalid/original.jpg");
assert.equal(cache.get(key(request,7)),"https://fixture.invalid/original.jpg");
assert.equal(cache.has(key(request,8)),false);
assert.equal(cache.has(key(processed,7)),false);
// Guard the real message plumbing: initial request identity is captured before
// the POST split; both content resolver paths use that identity, not params.url.
const handler = bg.slice(bg.indexOf('case "resolve":'),bg.indexOf('case "resolve2":'));
assert.ok(handler.indexOf("cache_url: msg.url") >= 0);
assert.ok(handler.indexOf("cache_url: msg.url") < handler.indexOf("msg.url = post_params[1]"));
assert.ok(handler.includes("makeResolveCacheKey(msg.url, msg.params.rule.id, getResolveCacheScope(origin))"));
assert.ok(bg.includes("makeResolveCacheKey(msg.url, msg.rule_id, getResolveCacheScope(origin))"));
assert.equal((content.match(/url: d\.cache_url,/g)||[]).length,2);
console.log("PASS: original resolver URL, POST identity, rule separation and cache message plumbing");

for(const other of [
 {...sender,tab:{...sender.tab,id:2}},
 {...sender,tab:{...sender.tab,incognito:true}},
 {...sender,tab:{...sender.tab,cookieStoreId:"firefox-container-1"}},
 {...sender,frameId:1},
 {...sender,url:"https://fixture.invalid/other"}
]) assert.notEqual(ctx.makeResolveCacheKey(request,7,ctx.getResolveCacheScope(other)),key(request,7));
assert.equal(ctx.getResolveCacheScope({}),null);
assert.equal(ctx.getResolveCacheScope({...sender,frameId:undefined}),null);
assert.equal(ctx.makeResolveCacheKey(request,7,null),null);
