"use strict";
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const original = JSON.parse(fs.readFileSync("sieve.jsn")).R_Flickr;
const ctx = vm.createContext({localStorage:{getItem:()=>null}});
vm.runInContext(fs.readFileSync("js/sieve_optimization.js","utf8"),ctx);
const layer = ctx.SieveOptimization;
const apply = rule => layer.apply("R_Flickr", {...rule});
const rule = apply(original);
assert.notEqual(rule.url, original.url);
for (const change of [{off:true},{url:"custom"},{res:"custom"},{img:"edited"},{link:"changed"}]) {
    const custom = {...original,...change};
    assert.deepEqual(apply(custom), custom);
}
const resolve = new Function("$",rule.res.slice(2));
const page = new Function("var $=arguments;return "+rule.url.slice(1));
assert.equal(page("flickr.com/photos/user/321/in/explore", "321"), "https://www.flickr.com/photos/user/321/");
const photo = "https://live.staticflickr.com/1/321_ab_b.jpg";
const preview = src => resolve({1:"321",_:'<meta property="og:image" content="'+src+'">'});
assert.equal(preview(photo),photo);
assert.equal(preview(photo.replace("321","322")),"");
assert.equal(preview(photo.replace("live.staticflickr.com","example.org")),"");
assert.equal(resolve({1:"321",_:""}),"");
layer.setEnabled(false);
assert.deepEqual(apply(original),original);
console.log("PASS: public Flickr photo metadata and source guards");
