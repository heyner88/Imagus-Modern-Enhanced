"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../js/background.js"),"utf8");
const helpers = source.slice(source.indexOf("var isSieveValid = function"),source.indexOf("var saveSieveBackup = function"));
const handlers = source.slice(source.indexOf('        case "sieve_recovery_list":'),source.indexOf('        case "settings_backup_create":'));
const page="moz-extension://test/options.html";
const old={Old:{link:"old"}}, active={New:{link:"new"}};
function run(msg,origin=page+"#sieve",fail=false,readFail=false,metadata=false) {
    const replies=[], saves=[];
    let cleared=0;
    const ctx=vm.createContext({
        chrome:{runtime:{getURL:()=>page,lastError:readFail?{message:"read failed"}:undefined}},
        cfg:{get(keys,cb){cb({sieve:active,sieve_backup:{at:100,source:"pre_save",sieve:old,...(metadata?{modlist:["Old"]}:{})}});}},
        updatePrefs(p,cb){saves.push(p);cb(fail?{ok:false,error:"quota"}:undefined);},
        resolveLRU:{clear(){cleared++;}},
        msg,e:{origin,postMessage:r=>replies.push(r)}
    });
    vm.runInContext(helpers+"\nswitch(msg.cmd){\n"+handlers+"\n}",ctx);
    return {replies:JSON.parse(JSON.stringify(replies)),saves:JSON.parse(JSON.stringify(saves)),cleared};
}
let a=run({cmd:"sieve_recovery_list"});
assert.deepEqual(a.replies,[{ok:true,activeCount:1,backups:[{index:0,at:100,source:"pre_save",count:1}]}]);
assert.equal(a.saves.length,0);
const restore={cmd:"sieve_recovery_restore",index:0,at:100,count:1};
a=run(restore);
assert.deepEqual(a.saves,[{sieve:old}]);
assert.deepEqual(a.replies,[{ok:true,reloadRequired:true}]);
assert.equal(a.cleared,1);
for(const msg of [{...restore,index:-1},{...restore,at:101},{...restore,count:2},{...restore,index:"0"}]) {
    a=run(msg);assert.equal(a.replies[0].ok,false);assert.equal(a.saves.length,0);
}
a=run(restore,"https://example.org/options.html");
assert.equal(a.replies[0].ok,false);assert.equal(a.saves.length,0);
a=run(restore,page,true);
assert.equal(a.replies[0].ok,false);assert.equal(a.cleared,0);
a=run({cmd:"sieve_recovery_list"},page,false,true);
assert.equal(a.replies[0].ok,false);
console.log("PASS: Sieve recovery listing, authorization, stale selection and failure handling");

a=run(restore,page,false,false,true);
assert.deepEqual(a.saves,[{sieve:old,modlist:["Old"]}]);
a=run({...restore,cmd:"sieve_recovery_export"},page,false,false,true);
assert.deepEqual(a.replies,[{ok:true,snapshot:{at:100,source:"pre_save",sieve:old,modlist:["Old"]}}]);
assert.equal(a.saves.length,0);
assert.equal(a.cleared,0);
a=run({...restore,cmd:"sieve_recovery_export",at:101});
assert.equal(a.replies[0].ok,false);
