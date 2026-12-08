"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../js/background.js"),"utf8");
const code = source.slice(source.indexOf("var isSieveValid = function"),source.indexOf("var validateIncomingSieve = function")) + source.slice(source.indexOf("var buildSieveBackupHistory = function"),source.indexOf("var saveSieveBackup = function")) + source.slice(source.indexOf("var updatePrefs = (function"),source.indexOf("var getRuleTestRegex = function"));
const old = {Old:{link:"old"}}, candidate={New:{link:"new"}};
function run(fail, incoming=candidate, compileFail=false) {
  const events=[], oldRuntime=[{link:"old"}], replies=[];
  let request, saved;
  const runtime={};
  const ctx=vm.createContext({prefs_:{sieve:oldRuntime},chrome:{runtime},document:{baseURI:"test"},withBaseURI:()=> "defaults.jsn",diagError:()=>events.push("error"),cacheSieve:s=>events.push("activate"),compileSieve(s){if(compileFail)throw Error("compile fixture");return s;},activateCompiledSieve:s=>events.push("activate"),cfg:{
    get(keys,cb){assert.ok(keys.includes("sieve"));cb({sieve:old});},
    set(items,cb){saved=JSON.parse(JSON.stringify(items));events.push("save");if(fail)runtime.lastError={message:"quota"};cb();delete runtime.lastError;}
  },XMLHttpRequest:function(){request=this;this.overrideMimeType=()=>{};this.open=()=>{};this.send=()=>{};}});
  vm.runInContext(code,ctx);
  ctx.updatePrefs({sieve:incoming},r=>replies.push(r));
  if(request){request.responseText="{}";request.onload();}
  return {events,saved,replies,retained:ctx.prefs_.sieve===oldRuntime};
}
let a=run(false);
assert.deepEqual(a.events,["save","activate"]);
assert.deepEqual(a.saved.sieve,candidate);
assert.deepEqual(a.saved.sieve_backup.sieve,old);
assert.deepEqual(a.saved.sieve_backup_history.map(x=>x.sieve),[old]);
a=run(true);
assert.deepEqual(a.events,["save","error"]);
assert.equal(a.retained,true);
assert.equal(a.replies[0].ok,false);
a=run(false,{bad:null});
assert.deepEqual(a.events,["error"]);
assert.equal(a.retained,true);
assert.equal(a.replies[0].ok,false);
console.log("PASS: Sieve backup, storage failure and activation ordering");

a=run(false,candidate,true);
assert.deepEqual(a.events,[]);
assert.equal(a.retained,true);
assert.equal(a.saved,undefined);
assert.equal(a.replies[0].ok,false);
