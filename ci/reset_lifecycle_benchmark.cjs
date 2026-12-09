// Policy-level lifecycle qualification; no browser or GC claims.
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const src=fs.readFileSync('includes/content.js','utf8');
const start=src.indexOf('        reset: function (preventImmediateHover, preserveResolver)');
const end=src.indexOf('        onVisibilityChange: function (',start);
assert(start>=0&&end>start);
const active=new Map(), listeners=new Set();
let serial=0,loads=0;
const noop=()=>{};
const el=()=>({style:{setProperty:noop},removeAttribute(k){delete this[k]},src:'fixture'});
const PVI={DIV:el(),LDR:el(),VID:el(),IMG:el(),CTL:el(),anim:{},state:4,
 pinDragEnd:noop,HD_cursor:noop,scroller:noop,wheeler:()=>{},_throttled_m_move:()=>{},
 pinDragMove:()=>{},timers:{}};
PVI.VID.load=()=>loads++;
const win={removeEventListener(type,fn){listeners.delete(fn)}};
const cfg={hz:{LDRanimate:false}};
const clear=id=>active.delete(id);
vm.runInNewContext('Object.assign(PVI,{'+src.slice(start,end)+'});',
 {PVI,win,cfg,platform:{wheel:'wheel',transform:'transform'},clearTimeout:clear,clearInterval:clear});
function timer(name){const id=++serial;active.set(id,name);PVI.timers[name]=id;return id}
let preserved=0;
for(let i=0;i<2000;i++){
 PVI.state=4;PVI.node={};PVI.CNT=i%2?PVI.IMG:PVI.VID;PVI.CNT.src='fixture';
 PVI.pinned=true;PVI._pinDragging=true;PVI._pinDrag={};
 for(const fn of [PVI.pinDragMove,PVI.pinDragEnd,PVI._throttled_m_move,PVI.wheeler]) listeners.add(fn);
 for(const name of ['preview','onReady','delayed_loader','anim_end','cursor_hide']) timer(name);
 const resolver=timer('resolver');
 const keep=i%4===0;
 PVI.reset(false,keep);
 assert.equal(PVI.state,1);assert.equal(PVI.node,null);assert.equal(PVI._pinDrag,null);
 assert.equal(PVI.pinned,false);assert.equal(PVI._pinDragging,false);
 assert.equal(PVI.CNT.src,undefined);assert.equal(PVI.DIV.style.display,'none');
 assert.equal(PVI.LDR.style.display,'none');assert.equal(listeners.size,0);
 assert.equal(active.size,keep?1:0);
 assert.equal(Object.keys(PVI.timers).length,keep?1:0);
 if(keep){assert.equal(PVI.timers.resolver,resolver);assert(active.has(resolver));preserved++;
 PVI.reset(false,false);assert.equal(active.size,0);assert.equal(Object.keys(PVI.timers).length,0);}
}
assert.equal(active.size,0);assert.equal(listeners.size,0);
const report={status:'passed',cycles:2000,preservedResolverCases:preserved,remainingModeledTimers:active.size,remainingModeledListeners:listeners.size,videoLoadCalls:loads};
fs.mkdirSync('reports',{recursive:true});fs.writeFileSync('reports/reset-lifecycle.json',JSON.stringify(report,null,2));console.log(report);
