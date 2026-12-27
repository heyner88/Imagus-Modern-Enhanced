// Policy-level lifecycle qualification; no browser or GC claims.
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const src=fs.readFileSync('includes/content.js','utf8');
const start=src.indexOf('        reset: function (preventImmediateHover, preserveResolver)');
const end=src.indexOf('        onVisibilityChange: function (',start);
const interactionStart=src.indexOf('        releaseViewerInteraction: function ()');
assert(interactionStart>=0&&interactionStart<start);
assert(start>=0&&end>start);
const galleryStart=src.indexOf('        galleryThumbnailWindow: function (');
const galleryEnd=src.indexOf('        updateGalleryControls: function (',galleryStart);
assert(galleryStart>=0&&galleryEnd>galleryStart);
const actionsStart=src.indexOf('        setActionsExpanded: function (');
const actionsEnd=src.indexOf('        createPopupControls: function (',actionsStart);
assert(actionsStart>=0&&actionsEnd>actionsStart);
const managedStart=src.indexOf('        releaseManagedVideo: function (');
const managedEnd=src.indexOf('        startManagedVideo: function (',managedStart);
assert(managedStart>=0&&managedEnd>managedStart);
const gestureStart=src.indexOf('        bindPinGesture: function (');
const gestureEnd=src.indexOf('        // One geometry calculation',gestureStart);
const dragEndStart=src.indexOf('        pinDragEnd: function ()');
const dragEndEnd=src.indexOf('        downloadCurrent: function ()',dragEndStart);
assert(gestureStart>=0&&gestureEnd>gestureStart&&dragEndStart>=0&&dragEndEnd>dragEndStart);
const frameStart=src.indexOf('        cancelMoveFrame: function ()');
const frameEnd=src.indexOf('        m_move_show: function ()',frameStart);
assert(frameStart>=0&&frameEnd>frameStart);
const active=new Map(), listeners=new Map();
let serial=0,loads=0;
const noop=()=>{};
const el=()=>({style:{setProperty(k,v){this[k]=v;},removeProperty(k){delete this[k];}},removeAttribute(k){delete this[k]},src:'fixture'});
const PVI={DIV:el(),LDR:el(),VID:el(),IMG:el(),CTL:el(),CTL_VIDEO_CHROME:el(),CTL_GALLERY:el(),CTL_ACTIONS:el(),CTL_ACTION_TOGGLE:Object.assign(el(),{setAttribute(k,v){this[k]=v;}}),CTL_THUMBS:Object.assign(el(),{replaceChildren(){this.children=[];},children:[]}),anim:{},state:4,
 videoInteractive:()=>false,HD_cursor:noop,scroller:noop,wheeler:()=>{},_throttled_m_move:()=>{},
 pinDragMove:()=>{},timers:{}};
PVI.VID.load=()=>loads++;
PVI.DIV.appendChild=node=>{node.parentNode=PVI.DIV;};
const frames=new Set();
const win={cancelAnimationFrame(id){assert(frames.delete(id));},addEventListener:listen,removeEventListener(type,fn){const fns=listeners.get(type);if(fns){fns.delete(fn);if(!fns.size) listeners.delete(type);}}};
function listen(type,fn){if(!listeners.has(type)) listeners.set(type,new Set());listeners.get(type).add(fn);}
PVI._throttled_m_move.cancel=noop;
const cfg={hz:{LDRanimate:false}};
const clear=id=>active.delete(id);
vm.runInNewContext('Object.assign(PVI,{'+src.slice(frameStart,frameEnd)+src.slice(gestureStart,gestureEnd)+src.slice(dragEndStart,dragEndEnd)+src.slice(galleryStart,galleryEnd)+src.slice(actionsStart,actionsEnd)+src.slice(managedStart,managedEnd)+src.slice(interactionStart,end)+'});',
 {PVI,win,cfg,platform:{wheel:'wheel',transform:'transform'},clearTimeout:clear,clearInterval:clear});
function timer(name){const id=++serial;active.set(id,name);PVI.timers[name]=id;return id}
let preserved=0,managedDisposals=0,managedCases=0,observerDisconnections=0,observerCases=0;
for(let i=0;i<2000;i++){
 PVI.state=4;PVI.node={};PVI.CNT=i%2?PVI.IMG:PVI.VID;PVI.CNT.src='fixture';
 if(i%5===0){const shell=el(); PVI.CNT=shell; PVI._managedVideo={element:shell,dispose(){managedDisposals++;}}; managedCases++;}
 PVI.CTL.parentNode={};PVI.setActionsExpanded(true);
 PVI.CTL_THUMBS.children=[{}];PVI._galleryThumbnailAlbum=[];PVI._galleryThumbnailAttempts=new Set(['fixture']);PVI._galleryThumbnailLoads=true;
 PVI.CTL_GALLERY.textContent='2 / 5';PVI.CTL_GALLERY['aria-label']='Gallery item 2 of 5';
 PVI.pinned=true;PVI._pinDragging=true;PVI._pinDrag={};
 PVI.CTL_VIDEO_CHROME.style.setProperty('display','flex');PVI.DIV.style.setProperty('pointer-events','auto');
 PVI._endLivePinGesture=PVI.bindPinGesture(PVI.pinDragMove,()=>{
   PVI._endLivePinGesture=null;
   PVI.pinDragEnd();
 });
 assert.equal(listeners.size,3);listen('mousemove',PVI._throttled_m_move);listen('wheel',PVI.wheeler);
 if(i%3===0){PVI._legacyVideoObserver={disconnect(){observerDisconnections++;}};observerCases++;}
 PVI.VID.controls=true;PVI._pinVideoControls=false;
 PVI.DIV['data-pinned']='true';PVI._pinRetainLive=true;
 PVI._toolbarPointerDown=true;PVI._toolbarActive=true;
 for(const name of ['preview','onReady','delayed_loader','anim_end','cursor_hide']) timer(name);
 const resolver=timer('resolver');
 const keep=i%4===0;
 // Use a separate frame ID space (including zero), just like Firefox.
 PVI.timers.m_move=i;
 frames.add(i);
 PVI.reset(false,keep);
 assert.equal(frames.size,0);
 assert.equal(PVI._managedVideo||null,null);assert.equal(managedDisposals,managedCases);
 assert.equal(PVI.state,1);assert.equal(PVI.node,null);assert.equal(PVI._pinDrag,null);
 assert.equal(PVI.pinned,false);assert.equal(PVI._pinDragging,false);assert.equal(PVI._endLivePinGesture,null);
 assert.equal(PVI._legacyVideoObserver||null,null);assert.equal(observerDisconnections,observerCases);
 assert.equal(PVI.VID.controls,false);assert.equal(PVI._pinVideoControls,null);
 assert.equal(PVI.DIV['data-pinned'],undefined);assert.equal(PVI._pinRetainLive,false);
 assert.equal(PVI._toolbarPointerDown,false);assert.equal(PVI._toolbarActive,false);
 assert.equal(PVI.CTL_VIDEO_CHROME.style.display,'none');assert.equal(PVI.DIV.style['pointer-events'],undefined);
 assert.equal(PVI.CNT.src,undefined);assert.equal(PVI.DIV.style.display,'none');
 assert.equal(PVI.CTL.parentNode,PVI.DIV);assert.equal(PVI._actionsExpanded,false);assert.equal(PVI.CTL_ACTION_TOGGLE['aria-expanded'],'false');
 assert.equal(PVI.CTL_THUMBS.children.length,0);assert.equal(PVI._galleryThumbnailAlbum,null);assert.equal(PVI._galleryThumbnailAttempts,null);assert.equal(PVI._galleryThumbnailLoads,false);
 assert.equal(PVI.CTL_GALLERY.textContent,'');assert.equal(PVI.CTL_GALLERY['aria-label'],undefined);
 assert.equal(PVI.LDR.style.display,'none');assert.equal(listeners.size,0);
 assert.equal(active.size,keep?1:0);
 assert.equal(Object.keys(PVI.timers).length,keep?1:0);
 if(keep){assert.equal(PVI.timers.resolver,resolver);assert(active.has(resolver));preserved++;
 PVI.reset(false,false);assert.equal(active.size,0);assert.equal(Object.keys(PVI.timers).length,0);}
}
assert.equal(active.size,0);assert.equal(listeners.size,0);
// Hide and reset can both call teardown; repeat cleanup without re-disposing.
PVI.releaseViewerInteraction();PVI.releaseViewerInteraction();
assert.equal(observerDisconnections,observerCases);assert.equal(managedDisposals,managedCases);
assert.equal(listeners.size,0);
// Exercise the real throttle with deterministic time and delayed timer delivery.
const throttleStart=src.indexOf('function throttle(fn, wait) {');
const throttleEnd=src.indexOf('\n// Share only',throttleStart);
assert(throttleStart>=0&&throttleEnd>throttleStart);
let now=100, sequence=0;
const pending=new Map(), delivered=[];
const throttleContext=vm.createContext({Date:{now:()=>now},
 setTimeout(fn){const id=++sequence;pending.set(id,fn);return id},
 clearTimeout(id){pending.delete(id)}});
vm.runInContext(src.slice(throttleStart,throttleEnd),throttleContext);
const move=throttleContext.throttle(v=>delivered.push(v),16);
move('first'); now=105;move('obsolete');
assert.equal(pending.size,1);
now=120;move('latest');
assert.equal(pending.size,0);
assert.deepEqual(delivered,['first','latest']);
now=125;move('cancelled');assert.equal(pending.size,1);
move.cancel();assert.equal(pending.size,0);
move('new-hover');assert.deepEqual(delivered,['first','latest','new-hover']);
now=130;move('trailing-old');now=135;move('trailing-new');
assert.equal(pending.size,1);
now=141;const [id,fn]=pending.entries().next().value;pending.delete(id);fn();
assert.deepEqual(delivered,['first','latest','new-hover','trailing-new']);
move.cancel();assert.equal(pending.size,0);
console.log('Hover throttle latest-event delivery and cancellation passed');
const report={status:'passed',cycles:2000,preservedResolverCases:preserved,remainingModeledTimers:active.size,remainingModeledListeners:listeners.size,videoLoadCalls:loads,managedCases,managedDisposals,observerCases,observerDisconnections};
fs.mkdirSync('reports',{recursive:true});fs.writeFileSync('reports/reset-lifecycle.json',JSON.stringify(report,null,2));console.log(report);

 // Exercise actual media-size decision logic without a browser layout engine.
{
 const a=src.indexOf('        isEnlargeable: function (');
 const z=src.indexOf('\n        },',a)+11;
 assert(a>=0&&z>a);
 const media={CNT:null,IMG:null};
 vm.runInNewContext('Object.assign(PVI,{'+src.slice(a,z)+'});',{PVI:media,topWinW:1920,topWinH:1080,cfg:{hz:{}}});
 let reads=0;
 const tiny={naturalWidth:2,naturalHeight:2,get clientWidth(){reads++;return 2},get clientHeight(){reads++;return 2}};
 assert.equal(media.isEnlargeable(tiny),false);
 assert.equal(reads,0);
 const container={get clientWidth(){reads++;return 100},get clientHeight(){reads++;return 100},getBoundingClientRect(){return {left:0,top:0,right:100,bottom:100}}};
 const image={naturalWidth:800,naturalHeight:600,getBoundingClientRect(){return {left:0,top:0,right:300,bottom:200}}};
 assert.equal(media.isEnlargeable(container,image,true),true);
 assert.equal(reads,0);
 console.log('Media geometry: tiny and overflow paths avoid unused client size reads');
}
