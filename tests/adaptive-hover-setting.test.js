"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const read=p=>fs.readFileSync(path.resolve(__dirname,"..",p),"utf8");
const source=read("includes/content.js");
const start=source.indexOf("function adaptiveHoverDelay("),end=source.indexOf("// End adaptive hover policy.",start);
assert(start>=0&&end>start);
const fn=vm.runInNewContext(source.slice(start,end)+"\nadaptiveHoverDelay");
assert.equal(JSON.parse(read("defaults.jsn")).hz.adaptiveHover,false);
assert.match(read("options.html"),/<input id="hz_adaptiveHover" name="hz_adaptiveHover" type="checkbox">/);
for(const delay of [0,150,249,250,300,500,700,701,900,5000]){
 assert.equal(fn(false,delay,false,false),delay);
 assert.equal(fn(undefined,delay,false,false),delay);
 assert.equal(fn("true",delay,false,false),delay);
 assert.equal(fn(true,delay,true,false),delay);
 assert.equal(fn(true,delay,false,true),delay);
 assert.equal(fn(true,delay,false,false),delay>=250&&delay<=700?250:delay);
}
assert.equal(fn(true,NaN,false,false),NaN);
assert.equal(fn(true,Infinity,false,false),Infinity);
console.log("PASS: production Adaptive Hover opt-in, custom delay boundaries and exclusions");
