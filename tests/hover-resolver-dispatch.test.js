"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const source=fs.readFileSync(path.resolve(__dirname,"../includes/content.js"),"utf8");
const start=source.indexOf("function canReuseHoverResolve("),end=source.indexOf("// End hover resolver dispatch guard.",start);
assert(start>=0&&end>start);
const fn=vm.runInNewContext(source.slice(start,end)+"\ncanReuseHoverResolve");
const d={URL:"https://example.org/video",params:{rule:{id:1}},hoverResolveId:0,hoverResolveSentAt:100};
assert.equal(fn(d,d,101),true);
assert.equal(fn(d,{...d},101),false);
assert.equal(fn(d,d,30099),true);
assert.equal(fn(d,d,30100),false);
assert.equal(fn(d,d,99),false);
for(const x of [{...d,URL:"https://example.org/video :id=1"},{...d,URL:"blob:https://example.org/a"},{...d,params:{rule:{skip_resolve:true}}},{...d,hoverResolveId:undefined},{...d,hoverResolveId:-1},{...d,hoverResolveSentAt:undefined}]){
 assert.equal(fn(x,x,101),false);
}
assert.equal(fn(null,null,101),false);
assert(source.includes("hoverDispatch && trg === PVI.TRG && trg.IMGS_c_resolved === descriptor"));
assert(source.includes("completedDescriptor.hoverResolveId === d.id"));
console.log("PASS: same-descriptor hover GET dispatch guard");
