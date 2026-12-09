// Regression test for the production preload queue, with deterministic fake timers.
const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const s=fs.readFileSync('includes/content.js','utf8');
const a=s.indexOf('        preload: function (e) {'),z=s.indexOf('        toggle: function (disable)',a);
assert(a>=0&&z>a);
const timers=new Map(), processed=[], images=[];
let serial=0;
const node=i=>({nodeType:1,nodeName:'IMG',isConnected:true,id:i});
const initial=Array.from({length:10000},(_,i)=>node(i));
const extra=Array.from({length:3000},(_,i)=>node(i+10000));
initial[17].isConnected=false;
initial[42].IMGS_c=true;
const doc={body:{nodeType:1,items:initial}};
const PVI={timers:{},perf:{enabled:false},collectMediaNodes(t,sel,out){out.push(...t.items)},find(n){processed.push(n.id);return n.id%1000===0?'https://example.test/'+n.id+'.jpg':false}};
class Image{set src(v){images.push(v)}}
vm.runInNewContext('Object.assign(PVI,{'+s.slice(a,z)+'});',{PVI,doc,win:{WeakSet},cfg:{hz:{hiRes:false}},Image,rgxIsSVG:/\.svg$/,setTimeout(fn){const id=++serial;timers.set(id,fn);return id},clearTimeout(id){timers.delete(id)}});
function step(){const [id,fn]=timers.entries().next().value;timers.delete(id);fn()}
PVI.preload();
for(let i=0;i<30;i++)step();
PVI.preload({type:'mutation',targets:[{nodeType:1,items:extra.concat(extra)}]});
while(timers.size)step();
assert.deepEqual(processed,Array.from({length:13000},(_,i)=>i).filter(i=>i!==17&&i!==42));
assert.equal(images.length,13);
assert.equal(PVI.preloading.length,0);assert.equal(PVI.preloadHead,0);
assert.equal(PVI.resolve_delay,0);
PVI.preload({type:'mutation',targets:[{nodeType:1,items:[node(14000),node(14001)]}]});
assert(timers.size);
PVI.preload(false);
assert.equal(timers.size,0);assert.equal(PVI.preloading,undefined);assert.equal(PVI.preloadHead,0);
// Mutation roots overlap when a container and its children are added in one delivery.
const parent={nodeType:1,items:[node(15000),node(15001)]};
const child={nodeType:1,parentNode:parent,items:[parent.items[1]]};
const detached={nodeType:1,isConnected:false,items:[node(15002)]};
const sibling={nodeType:1,items:[node(15003)]};
const scanned=[];
PVI.collectMediaNodes=(t,sel,out)=>{scanned.push(t);out.push(...t.items)};
PVI.preload();
while(timers.size)step();
scanned.length=0;
processed.length=0;
PVI.preload({type:'mutation',targets:[parent,child,parent,detached,sibling]});
while(timers.size)step();
assert.deepEqual(scanned,[parent,sibling]);
assert.deepEqual(processed,[15000,15001,15003]);
scanned.length=0;
processed.length=0;
for(const item of parent.items) delete item.IMGS_c_resolved;
PVI.preload({type:'mutation',targets:[child,parent]});
while(timers.size)step();
// A descendant delivered first must keep its original queue priority.
assert.deepEqual(scanned,[child,parent]);
assert.deepEqual(processed,[15001,15000]);
PVI.preload(false);
console.log('Overlapping mutation roots, detached roots and first-seen order passed');
console.log('Preload FIFO, dynamic append, duplicate suppression, cleanup and cancellation passed');
