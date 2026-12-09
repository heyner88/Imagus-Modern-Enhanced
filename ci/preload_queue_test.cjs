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
console.log('Preload FIFO, dynamic append, duplicate suppression, cleanup and cancellation passed');
