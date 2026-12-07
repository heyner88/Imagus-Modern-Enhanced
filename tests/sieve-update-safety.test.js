"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "js/background.js"), "utf8");
const validator = source.slice(source.indexOf("var isSieveValid = function"), source.indexOf("var saveSieveBackup = function"));
const updater = source.slice(source.indexOf("var updateSieve = function"), source.indexOf("// Second, independent runtime optimization"));
const good = {Example:{link:"example",to:"$&"}};
const bundled = JSON.parse(fs.readFileSync(path.join(root,"sieve.jsn"),"utf8"));
function run({stored=good, response="", status=200, network=false, backup=true}={}) {
    const calls = {restore:0, local:0, save:0, replies:[]};
    let xhr;
    const ctx = vm.createContext({
        console:{warn(){},info(){}}, app:{name:"test"}, prefs_:{tls:{},sieveRepository:"https://example.invalid"},
        chrome:{runtime:{getURL:x=>x}}, diagError(){},
        cfg:{get(key,cb){cb({sieve:stored});}},
        restoreSieveBackup(reason,cb){calls.restore++;cb(backup);},
        saveSieveBackup(){calls.save++;},
        updatePrefs(p,cb){calls.save++;cb();},
        XMLHttpRequest:function(){xhr=this;this.open=(method,url)=>{if(url==="sieve.jsn") calls.local++;};this.send=()=>{};this.overrideMimeType=()=>{};}
    });
    vm.runInContext(validator+updater,ctx);
    ctx.updateSieve(false,x=>calls.replies.push(x));
    xhr.responseText=response; xhr.status=status;
    if(network) xhr.onerror(); else xhr.onload();
    return calls;
}
const context = vm.createContext({});
vm.runInContext(validator,context);
assert.equal(context.validateIncomingSieve(bundled),"");
assert.equal(context.validateIncomingSieve(good),"");
assert.equal(context.validateIncomingSieve({custom:{img:"x",to:":\nreturn $[0]",off:true,extra:42}}),"");
for(const invalid of [null,[],{}, {a:null},{a:[]},{a:1},{a:{note:"oops"}},{a:{link:1}}, {a:{link:"x",res:{}}},JSON.parse('{"__proto__":{"link":"x"}}')]) {
    assert.ok(context.validateIncomingSieve(invalid),JSON.stringify(invalid));
}
for(const options of [{network:true},{response:"not json"},{response:"{}"},{response:'{"bad":null}'},{response:JSON.stringify(good),status:503}]) {
    const c=run(options);
    assert.equal(c.restore,0);
    assert.equal(c.save,0);
    assert.equal(c.replies.length,1);
    assert.equal(c.replies[0].ok,false);
}
const missing=run({stored:null,network:true});
assert.equal(missing.restore,1);
const fallback=run({stored:null,network:true,backup:false});
assert.equal(fallback.local,1);
const valid=run({response:JSON.stringify(good)});
assert.equal(valid.save,1);
assert.equal(valid.restore,0);
assert.equal(valid.replies.length,1);
assert.equal(valid.replies[0].updated.Example.link,"example");
console.log("PASS: bundled rules, incoming validation and failed-update recovery");
