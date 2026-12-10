"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../js/background.js"),"utf8");
const context = vm.createContext({URL});
vm.runInContext(source.slice(source.indexOf("function normalizeSiteProfiles"),source.indexOf("var updatePrefs =")),context);
const json = x => JSON.parse(JSON.stringify(x));
const raw = [
    {host:"example.com",overrides:{delay:650,adaptiveHover:true},includeSubdomains:true},
    {host:"media.example.com",overrides:{delay:400,preload:2},includeSubdomains:true},
    {host:"www.media.example.com",overrides:{adaptiveHover:false}},
    {host:"private.example.com",overrides:{delay:100}},
    {host:"127.0.0.1",overrides:{delay:700},includeSubdomains:true}
];
const profiles=context.normalizeSiteProfiles(raw);
assert.equal(profiles[4].includeSubdomains,undefined);
assert.equal(profiles[2].includeSubdomains,undefined);
const globalHz={delay:300,adaptiveHover:false,preload:0,history:false,siteProfiles:profiles};
const resolved=context.resolveSiteProfile(globalHz,"www.media.example.com");
assert.deepEqual(json(resolved.effective),{delay:400,adaptiveHover:false,preload:2});
assert.deepEqual(json(resolved.sources),{delay:"media.example.com",adaptiveHover:"www.media.example.com",preload:"media.example.com"});
assert.deepEqual(json(context.resolveSiteProfile(globalHz,"other.example.com").effective),{delay:650,adaptiveHover:true,preload:0});
assert.deepEqual(json(context.resolveSiteProfile(globalHz,"a.private.example.com").effective),{delay:650,adaptiveHover:true,preload:0});
assert.deepEqual(json(context.resolveSiteProfile(globalHz,"notexample.com").effective),{delay:300,adaptiveHover:false,preload:0});
assert.deepEqual(json(context.resolveSiteProfile(globalHz,"example.com.evil.test").effective),{delay:300,adaptiveHover:false,preload:0});
const actual=context.effectiveSiteHz(globalHz,"https://www.media.example.com/page");
assert.deepEqual(json(actual),{delay:400,adaptiveHover:false,preload:2,history:false});
assert.equal(context.effectiveSiteHz(globalHz,"file:///example.com").delay,300);
assert.equal(globalHz.delay,300);
assert.deepEqual(json(context.normalizeSiteProfiles(json(profiles))),json(profiles));
console.log("PASS: profile precedence, scope boundaries, legacy compatibility and privacy");
