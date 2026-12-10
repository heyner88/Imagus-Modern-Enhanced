"use strict";
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {spawnSync}=require("node:child_process");
const root=path.join(__dirname,"..");
for(const file of ["ci/vendor-videojs.sh","ci/package-videojs-candidate.sh"]){
    const result=spawnSync("bash",["-n",path.join(root,file)],{encoding:"utf8"});
    assert.equal(result.status,0,result.stderr);
}
const env={...process.env};
env.VIDEOJS_EXPECTED_INTEGRITY="sha512-invalid";
const rejected=spawnSync("bash",[path.join(root,"ci/vendor-videojs.sh")],{env,encoding:"utf8",timeout:5000});
assert.equal(rejected.status,1);
assert.match(rejected.stderr,/Video.js integrity override does not match pinned digest/);
const pinned=spawnSync("bash",[path.join(root,"ci/vendor-videojs.sh"),"--print-integrity"],{encoding:"utf8",env:{...env,VIDEOJS_EXPECTED_INTEGRITY:""}});
assert.equal(pinned.status,0,pinned.stderr);
assert.match(pinned.stdout.trim(),/^sha512-[A-Za-z0-9+/]{86}==$/);
const vendor=fs.readFileSync(path.join(root,"ci/vendor-videojs.sh"),"utf8");
assert(vendor.indexOf("Video.js archive integrity mismatch")<vendor.indexOf("tar -xzf"));
assert.match(vendor,/sha256sum -c SHA256SUMS/);
const manifest=JSON.parse(fs.readFileSync(path.join(root,"manifest.json"),"utf8"));
assert(!JSON.stringify(manifest.content_scripts).includes("vendor/videojs"));
console.log("PASS: Video.js packaging syntax, fail-closed integrity gate and inactive runtime");
