"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").join(__dirname,"../includes/content.js"),"utf8");
function element() {
    return {textContent:"",attributes:{},disabled:false,style:{
        values:{},setProperty(k,v){this.values[k]=v;}
    },setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];}};
}
const prev=element(),next=element(),counter=element();
const PVI={TRG:{IMGS_album:"test"},stack:{test:[1,["a",""],["b",""],["c",""]]},CTL_GALLERY:counter,CTL:{querySelector(s){return s.includes('"prev"')?prev:next;}}};
const cfg={hz:{popupLayout:"gallery",pileCycle:false}};
const ctx=vm.createContext({PVI,cfg,URL,doc:{baseURI:'https://example.com/gallery/'}});
const start=source.indexOf("        galleryState: function ()"),end=source.indexOf("        createPopupControls: function ()",start);
vm.runInContext("Object.assign(PVI,({"+source.slice(start,end)+"}));",ctx);
const json=x=>JSON.parse(JSON.stringify(x));
assert.deepEqual(json(PVI.galleryState()),{index:1,count:3,canPrevious:false,canNext:true,cycle:false});
PVI.updateGalleryControls(PVI.galleryState());
assert.equal(counter.textContent,"1 / 3");
assert.equal(prev.disabled,true);
assert.equal(next.disabled,false);
PVI.stack.test[0]=3;
PVI.updateGalleryControls(PVI.galleryState());
assert.equal(counter.textContent,"3 / 3");
assert.equal(counter.attributes["aria-label"],"Gallery item 3 of 3");
assert.equal(next.disabled,true);
assert.equal(prev.disabled,false);
cfg.hz.pileCycle=true;
PVI.updateGalleryControls(PVI.galleryState());
assert.equal(next.disabled,false);
assert.equal(prev.disabled,false);
PVI.stack.test[0]=2;
PVI.updateGalleryControls(PVI.galleryState());
assert.equal(counter.textContent,"2 / 3");
cfg.hz.popupLayout="minimal";
PVI.updateGalleryControls(PVI.galleryState());
assert.equal(counter.style.values.display,"none");
assert.equal(counter.textContent,"");
cfg.hz.popupLayout="gallery";
PVI.TRG={};
assert.equal(PVI.galleryState(),null);
PVI.updateGalleryControls(null);
assert.equal(counter.textContent,"");
PVI.TRG={IMGS_album:"test"};
PVI.stack.test[0]=99;
assert.equal(PVI.galleryState(),null);
PVI.stack.test=[1,["a"]];
assert.equal(PVI.galleryState(),null);
console.log("PASS: gallery counter, boundaries, cycling, reset and non-gallery isolation");

assert.deepEqual(json(PVI.galleryThumbnailWindow({index:1,count:10000})),[1,2,3,4,5]);
assert.deepEqual(json(PVI.galleryThumbnailWindow({index:5000,count:10000})),[4998,4999,5000,5001,5002]);
assert.deepEqual(json(PVI.galleryThumbnailWindow({index:10000,count:10000})),[9996,9997,9998,9999,10000]);
assert.deepEqual(json(PVI.galleryThumbnailWindow({index:2,count:3})),[1,2,3]);
assert.equal(PVI.galleryThumbnailSource(["https://cdn.example.com/a.jpg?size=large"]),"https://cdn.example.com/a.jpg?size=large");
assert.equal(PVI.galleryThumbnailSource(["relative.png"]),"https://example.com/gallery/relative.png");
for(const entry of [[["a.jpg","b.jpg"]],["#https://example.com/a.jpg"],["video.mp4"],["sound.mp3"],["javascript:evil.jpg"],["data:image/png,x.jpg"],["file:///a.jpg"],["extensionless"],null]){
    assert.equal(PVI.galleryThumbnailSource(entry),null);
}
console.log("PASS: bounded thumbnail window and conservative image source selection");

for(const [vw,vh] of [[1280,834],[1920,1080],[320,480],[600,400]]){
    for(const width of [120,800,6000]){
        const dock=PVI.galleryDock(width,vw,vh);
        assert(dock.left>=0 && dock.left+dock.width<=vw);
        assert(dock.top>=0 && dock.top+dock.height<=vh);
        assert(dock.height<=94);
        assert(dock.width<=640);
        assert(Math.abs(dock.left-(vw-dock.width)/2)<=1);
    }
}
assert.equal(PVI.galleryDock(800,1280,900,false,400).top,406);
assert.equal(PVI.galleryDock(800,1280,900,false,850).top,800);
assert.equal(PVI.galleryDock(800,1280,900,true,400).top,894);
PVI.DIV={getBoundingClientRect:()=>({left:200,right:1000,top:100,bottom:700})};
PVI.CTL.getBoundingClientRect=()=>({left:200,right:1000,top:720,bottom:814});
PVI.TRG={IMGS_album:"test",getBoundingClientRect:()=>({left:50,right:100,top:350,bottom:400})};
assert.equal(PVI.galleryContainsPoint(150,390),true);
assert.equal(PVI.galleryContainsPoint(600,710),true);
assert.equal(PVI.galleryContainsPoint(700,770),true);
assert.equal(PVI.galleryContainsPoint(1100,770),false);
assert.equal(PVI.galleryContainsPoint(700,850),false);
assert.equal(PVI.galleryContainsPoint(55,110),false);
assert.equal(PVI.galleryContainsPoint(55,790),false);
assert.equal(PVI.galleryContainsPoint(undefined,770),false);
PVI.stack.test=[1,["a"],["b"]];
PVI.state=4;
assert.equal(PVI.galleryInteractive(),true);
cfg.hz.popupLayout="minimal";
assert.equal(PVI.galleryInteractive(),false);
console.log("PASS: dock viewport bounds and interactive hover corridor");

cfg.hz.popupLayout="gallery";
PVI.TRG={};
assert.equal(PVI.galleryInteractive(),true);
assert.equal(PVI.galleryDock(600,600,400,true).height,0);
PVI.CTL_ACTIONS=element();
PVI.CTL_ACTION_TOGGLE=element();
PVI.setActionsExpanded(true);
assert.equal(PVI.CTL_ACTIONS.style.values.display,"grid");
assert.equal(PVI.CTL_ACTION_TOGGLE.attributes["aria-expanded"],"true");
PVI.setActionsExpanded(false);
assert.equal(PVI.CTL_ACTIONS.style.values.display,"none");
assert.equal(PVI.CTL_ACTION_TOGGLE.attributes["aria-expanded"],"false");
console.log("PASS: compact standalone media dock and action menu visibility");

const pinStart=source.indexOf("        mediaPinPolicy: function ("),pinEnd=source.indexOf("        createPinnedCard: function ()",pinStart);
vm.runInContext("Object.assign(PVI,({"+source.slice(pinStart,pinEnd)+"}));",ctx);
PVI.CNT=PVI.IMG={localName:"img",complete:true,naturalWidth:320,src:"https://example.com/image.jpg"};
assert.equal(PVI.canSnapshotImage(),true);
for(const src of ["blob:https://example.com/id","data:image/png;base64,abc","https://example.com/video.mp4","https://example.com/video.webm"]){
    PVI.IMG.src=src;
    assert.equal(PVI.canSnapshotImage(),false);
}
PVI.IMG.src="https://example.com/image.jpg";
PVI.IMG.naturalWidth=0;
assert.equal(PVI.canSnapshotImage(),false);
PVI.IMG.naturalWidth=320;
PVI.VID={localName:"video",src:"blob:https://example.com/live",style:{display:"block"}};
assert.equal(PVI.canSnapshotImage(),false);
PVI.CNT=PVI.VID;
assert.equal(PVI.canSnapshotImage(),false);
console.log("PASS: live and non-reloadable media excluded from image snapshots");

assert.equal(PVI.galleryDownloadSource(["https://example.com/thumb.jpg"]),"https://example.com/thumb.jpg");
assert.equal(PVI.galleryDownloadSource([["https://example.com/low.jpg","#https://example.com/high.png"]]),"https://example.com/high.png");
assert.equal(PVI.galleryDownloadSource([["javascript:alert(1)","https://example.com/video.mp4"]]),null);
assert.equal(PVI.galleryDownloadSource(["https://user:pass@example.com/a.jpg"]),null);
PVI.TRG={IMGS_album:"test"}; PVI.stack.test=[1,...Array.from({length:75},(_,i)=>["https://example.com/"+i+".jpg"])];
PVI._galleryThumbnailAlbum=PVI.stack.test;
PVI.updateGalleryThumbnails=()=>{};
PVI.gallerySelectionAction("mode");
PVI.gallerySelectionAction("item",2);
assert.equal(PVI._gallerySelected.has(2),true);
PVI.gallerySelectionAction("item",2);
assert.equal(PVI._gallerySelected.size,0);
PVI.gallerySelectionAction("all");
assert.equal(PVI._gallerySelected.size,50);
PVI.gallerySelectionAction("clear");
assert.equal(PVI._gallerySelected.size,0);
PVI.gallerySelectionAction("mode");
assert.equal(PVI._gallerySelecting,false);
console.log("PASS: selected image URLs, HD priority, bounded selection");

const placementStart=source.indexOf("        pinnedPlacement: function"),placementEnd=source.indexOf("        resizePinnedCard: function",placementStart);
vm.runInContext("Object.assign(PVI,({"+source.slice(placementStart,placementEnd)+"}));",ctx);
const preferred={left:20,top:30,width:300,height:200};
assert.deepEqual(json(PVI.pinnedPlacement(preferred,1000,700,[])),{left:20,top:30});
const box={left:20,top:30,right:320,bottom:230};
const pos=PVI.pinnedPlacement(preferred,1000,700,[box]);
const overlap=(p,w,h,b)=>Math.max(0,Math.min(p.left+w,b.right)-Math.max(p.left,b.left))*Math.max(0,Math.min(p.top+h,b.bottom)-Math.max(p.top,b.top));
assert.equal(overlap(pos,300,200,box),0);
assert.deepEqual(box,{left:20,top:30,right:320,bottom:230});
const crowded=PVI.pinnedPlacement({left:0,top:0,width:400,height:300},500,400,[{left:0,top:0,right:400,bottom:300}]);
assert.deepEqual(json(crowded),{left:100,top:100});
assert.deepEqual(json(PVI.pinnedPlacement({left:-20,top:900,width:3000,height:3000},500,400,[box])),{left:0,top:0});
assert.deepEqual(json(PVI.pinnedPlacement(preferred,1000,700,[box])),json(pos));
console.log("PASS: pinned placement preserves existing cards, avoids available overlap, clamps and minimizes crowded overlap");

const rect=(left,top,right,bottom)=>({left,top,right,bottom});
const bounds=r=>({getBoundingClientRect:()=>r});
PVI.CTL=null;
PVI.CTL_ACTION_WRAP=null;
PVI._actionsExpanded=false;
PVI.state=4;
cfg.hz.popupLayout="minimal";
for(const [target,popup,frame,bridge,edge,outside] of [
    [rect(50,300,150,400),rect(240,250,600,500),rect(240,250,680,540),[195,350],[670,530],[900,800]],
    [rect(700,300,800,400),rect(240,250,600,500),rect(180,250,600,540),[650,350],[190,530],[20,800]],
    [rect(300,50,400,150),rect(250,240,500,600),rect(250,240,540,680),[350,195],[530,670],[900,800]],
    [rect(300,700,400,800),rect(250,240,500,600),rect(250,180,540,600),[350,650],[530,190],[900,20]]
]){
    PVI.TRG=bounds(target);
    PVI.DIV=bounds(popup);
    PVI.CNT={...bounds(popup),querySelector:()=>bounds(frame)};
    PVI._managedVideo={element:PVI.CNT};
    assert.equal(PVI.galleryInteractive(),true);
    assert.equal(PVI.galleryContainsPoint(...bridge),true);
    assert.equal(PVI.galleryContainsPoint(...edge),true);
    assert.equal(PVI.galleryContainsPoint(...outside),false);
    PVI._managedVideo=null;
    assert.equal(PVI.galleryInteractive(),false);
    assert.equal(PVI.galleryContainsPoint(...edge),false);
}
console.log("PASS: managed streaming iframe bounds and four-direction hover corridors");

PVI._managedVideo=null;
PVI.state=4;
cfg.hz.popupLayout="minimal";
PVI.TRG={getBoundingClientRect:()=>({left:20,top:100,right:100,bottom:180})};
PVI.DIV={getBoundingClientRect:()=>({left:180,top:80,right:480,bottom:280})};
PVI.VID=PVI.CNT={getBoundingClientRect:()=>({left:180,top:80,right:480,bottom:280})};
assert.equal(PVI.videoInteractive(),true);
assert.equal(PVI.galleryInteractive(),true);
assert.equal(PVI.galleryContainsPoint(140,140),true);
assert.equal(PVI.galleryContainsPoint(495,270),true);
assert.equal(PVI.galleryContainsPoint(600,400),false);
PVI.CNT=PVI.IMG={};
assert.equal(PVI.videoInteractive(),false);
assert.equal(PVI.galleryInteractive(),false);
PVI.CNT=PVI.VID;
PVI.state=3;
assert.equal(PVI.videoInteractive(),false);
console.log("PASS: native video hover interaction independent of popup layout");

PVI.state=4;
PVI.CNT=PVI.IMG={localName:"img",src:"data:image/svg+xml,placeholder"};
const tech=element(),legacy=element();
legacy.getBoundingClientRect=()=>rect(180,80,480,280);
legacy.querySelector=selector=>selector==="video.vjs-tech"?tech:null;
legacy.parentNode=PVI.DIV;
PVI.DIV.querySelector=selector=>selector==="#imagus-extension.imagus-videojs"?legacy:null;
assert.equal(PVI.legacyVideoPlayer(),legacy);
assert.equal(PVI.videoInteractive(),true);
assert.equal(PVI.galleryInteractive(),true);
assert.equal(PVI.galleryContainsPoint(140,140),true);
assert.equal(PVI.canSnapshotImage(),false);
PVI.pinned=true;
PVI.updatePopupControls=()=>{};
PVI.syncLegacyVideo();
assert.equal(tech.style.values["pointer-events"],"auto");
assert.equal(legacy.style.values["pointer-events"],"auto");
assert.equal(PVI._pinRetainLive,true);
legacy.parentNode={};
assert.equal(PVI.legacyVideoPlayer(),null);
assert.equal(PVI.videoInteractive(),false);
console.log("PASS: community Video.js SVG placeholder recognized as interactive live video");

 // Capability classification is independent of the configured toolbar layout.
PVI._managedVideo=null;
PVI.DIV.querySelector=()=>null;
for(const layout of ["minimal","gallery","developer"]){
    cfg.hz.popupLayout=layout;
    for(const state of [3,4]){
        PVI.state=state;
        for(const kind of ["image","nativeVideo","managedVideo","legacyVideo","unknown"]){
            PVI.IMG={localName:"img"};
            PVI.VID={localName:"video"};
            const managed={};
            PVI._managedVideo=kind==="managedVideo"?{element:managed}:null;
            legacy.parentNode=kind==="legacyVideo"?PVI.DIV:null;
            PVI.DIV.querySelector=()=>kind==="legacyVideo"?legacy:null;
            PVI.CNT=kind==="image"||kind==="legacyVideo"?PVI.IMG:
                kind==="nativeVideo"?PVI.VID:kind==="managedVideo"?managed:{};
            const c=PVI.mediaCapabilities();
            const isVideo=kind.endsWith("Video");
            assert.equal(c.kind,kind);
            assert.equal(c.ready,state===4);
            assert.equal(c.interactiveVideo,state===4&&isVideo);
            assert.equal(c.hoverPadding,state===4&&isVideo?24:8);
            assert.equal(c.nativeVideo,kind==="nativeVideo");
            assert.equal(c.overlayVideo,kind==="managedVideo"||kind==="legacyVideo");
            assert.equal(c.surface,kind==="legacyVideo"?legacy:PVI.CNT);
            assert.equal(c.imageTransforms,kind==="image"||(kind==="legacyVideo"&&state!==4));
        }
    }
}
PVI.state=4;PVI.CNT=PVI.IMG;PVI._managedVideo=null;
PVI.DIV.querySelector=()=>null;
assert.equal(PVI.mediaCapabilities().kind,"image");
legacy.parentNode=PVI.DIV;
PVI.DIV.querySelector=()=>legacy;
assert.equal(PVI.mediaCapabilities().kind,"legacyVideo");
PVI.DIV.querySelector=()=>null;
assert.equal(PVI.mediaCapabilities().kind,"image");
PVI.CNT=null;
assert.equal(PVI.mediaCapabilities().kind,"unknown");
assert.equal(PVI.mediaCapabilities().interactiveVideo,false);
console.log("PASS: shared capabilities across media kinds, layouts, readiness and late overlay transitions");

 // Pin policy must never turn a live overlay into a placeholder snapshot.
PVI.state=4; PVI._managedVideo=null;
PVI.DIV.querySelector=()=>null;
PVI.VID={localName:"video",style:{display:"none"}};
PVI.CNT=PVI.IMG={localName:"img",complete:true,naturalWidth:320,src:"https://example.com/image.jpg"};
assert.equal(PVI.mediaPinPolicy().mode,"snapshot");
for(const src of ["data:image/png;base64,abc","blob:https://example.com/id","https://example.com/stream.m3u8"]){
    PVI.IMG.src=src;
    assert.equal(PVI.mediaPinPolicy().mode,"live");
}
PVI.IMG.src="https://example.com/image.jpg";
legacy.parentNode=PVI.DIV; PVI.DIV.querySelector=()=>legacy;
assert.equal(PVI.mediaPinPolicy().kind,"legacyVideo");
assert.equal(PVI.mediaPinPolicy().mode,"live");
PVI.DIV.querySelector=()=>null;
assert.equal(PVI.mediaPinPolicy().mode,"snapshot");
PVI.VID=PVI.CNT={localName:"video",readyState:2,videoWidth:320,duration:10,
    parentNode:PVI.DIV,src:"https://example.com/video.mp4"};
assert.equal(PVI.mediaPinPolicy().mode,"detach");
for(const src of ["blob:https://example.com/video","https://example.com/stream.mpd","https://user:pass@example.com/video.mp4"]){
    PVI.VID.src=src;
    assert.equal(PVI.mediaPinPolicy().mode,"live");
}
PVI.VID.src="https://example.com/video.mp4";
PVI.VID.duration=Infinity;
assert.equal(PVI.mediaPinPolicy().mode,"live");
PVI.VID.duration=10; PVI.VID.srcObject={};
assert.equal(PVI.mediaPinPolicy().mode,"live");
PVI.VID.srcObject=null;
assert.equal(PVI.mediaPinPolicy().mode,"detach");
PVI.state=3;
assert.equal(PVI.mediaPinPolicy().mode,"unavailable");
PVI.state=4;
PVI.CNT={}; PVI._managedVideo={element:PVI.CNT};
assert.equal(PVI.mediaPinPolicy().mode,"live");
PVI._managedVideo=null;
assert.equal(PVI.mediaPinPolicy().kind,"unknown");
assert.equal(PVI.mediaPinPolicy().mode,"live");
console.log("PASS: pin policy preserves source eligibility and live overlay identity");

 // Shared pointer routing protects live controls while preserving image dragging.
PVI.state=4;PVI.pinned=true;PVI._managedVideo=null;
const inside={},outside={},cardTarget={closest:s=>s===".imagus-pinned-card"?{}:null};
PVI.DIV.contains=t=>t===inside;
PVI.DIV.querySelector=()=>null;
PVI.CNT=PVI.IMG={};
assert.equal(PVI.mediaPointerRoute(inside,0),"dragImage");
assert.equal(PVI.mediaPointerRoute(inside,2),"default");
assert.equal(PVI.mediaPointerRoute(outside,0),"default");
assert.equal(PVI.mediaPointerRoute(cardTarget,0),"independentCard");
PVI.pinned=false;
assert.equal(PVI.mediaPointerRoute(inside,0),"default");
PVI.pinned=true;PVI.state=3;
assert.equal(PVI.mediaPointerRoute(inside,0),"default");
PVI.state=4;PVI.CNT=PVI.VID={};
assert.equal(PVI.mediaPointerRoute(PVI.VID,0),"player");
assert.equal(PVI.mediaPointerRoute(inside,0),"default");
PVI.CNT=PVI.IMG;
legacy.parentNode=PVI.DIV;
legacy.contains=t=>t===inside;
PVI.DIV.querySelector=()=>legacy;
assert.equal(PVI.mediaPointerRoute(inside,0),"player");
PVI.state=3;
assert.equal(PVI.mediaPointerRoute(inside,0),"player");
PVI.DIV.querySelector=()=>null;
PVI.CNT={contains:t=>t===inside};PVI._managedVideo={element:PVI.CNT};
assert.equal(PVI.mediaPointerRoute(inside,0),"player");
PVI.state=4;
assert.equal(PVI.mediaPointerRoute(inside,2),"player");
assert.equal(PVI.mediaPointerRoute(null,0),"default");
const drag={left:100,top:150,startX:20,startY:30};
assert.deepEqual(json(PVI.pinDragPosition(drag,40,60,200,100,800,600)),{left:120,top:180});
assert.deepEqual(json(PVI.pinDragPosition(drag,-1000,-1000,200,100,800,600)),{left:0,top:0});
assert.deepEqual(json(PVI.pinDragPosition(drag,1000,1000,200,100,800,600)),{left:600,top:500});
assert.deepEqual(json(PVI.pinDragPosition(drag,40,60,900,700,800,600)),{left:0,top:0});
console.log("PASS: shared pointer routing and clamped drag geometry");

 // Capture lifecycle: release, blur and explicit cancellation are idempotent.
const listeners=new Map();
ctx.win={
    addEventListener(type,fn,capture){assert.equal(capture,true);if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);},
    removeEventListener(type,fn,capture){assert.equal(capture,true);listeners.get(type)?.delete(fn);}
};
const fire=type=>{for(const fn of [...(listeners.get(type)||[])])fn({type});};
const count=()=>[...listeners.values()].reduce((n,set)=>n+set.size,0);
for(const reason of ["mouseup","blur","cancel"]){
    let moved=0,finished=0;
    const end=PVI.bindPinGesture(()=>moved++,()=>finished++);
    assert.equal(count(),3);
    fire("mousemove");assert.equal(moved,1);
    if(reason==="cancel")end();else fire(reason);
    assert.equal(count(),0);
    assert.equal(finished,1);
    end();fire("mousemove");fire("mouseup");
    assert.equal(finished,1);assert.equal(moved,1);
}
let first=0,second=0;
const endFirst=PVI.bindPinGesture(()=>{},()=>first++);
const endSecond=PVI.bindPinGesture(()=>{},()=>second++);
endFirst();assert.equal(count(),3);assert.equal(second,0);
endSecond();assert.equal(count(),0);assert.equal(first,1);assert.equal(second,1);
console.log("PASS: shared pinned gesture capture, cancellation and listener isolation");

 // Focused keyboard ownership and consistent detached-card movement.
const input={nodeName:"INPUT"},textarea={nodeName:"TEXTAREA"},editable={isContentEditable:true},select={nodeName:"SELECT"};
const keyRoute=(target,key)=>PVI.mediaKeyboardRoute({target,key});
cfg.hz.scOffInInput=true;
PVI._actionsExpanded=false;PVI._managedVideo=null;PVI.DIV.querySelector=()=>null;
PVI.CNT=PVI.IMG={};PVI.CTL=null;PVI.CTL_VIDEO_CHROME=null;
for(const target of [input,textarea,editable,select])assert.equal(keyRoute(target,"ArrowLeft"),"local");
cfg.hz.scOffInInput=false;assert.equal(keyRoute(input,"ArrowLeft"),"global");
cfg.hz.scOffInInput=true;
const focusedCard={closest:s=>s===".imagus-pinned-card"?{}:null};
PVI._actionsExpanded=true;
assert.equal(keyRoute(focusedCard,"Escape"),"local");
assert.equal(keyRoute(input,"Escape"),"local");
assert.equal(keyRoute({},"Escape"),"closeActions");
PVI._actionsExpanded=false;
const control={};PVI.CTL={contains:t=>t===control};
for(const key of ["Enter"," ","Tab"])assert.equal(keyRoute(control,key),"local");
assert.equal(keyRoute(control,"ArrowLeft"),"global");
PVI.CTL=null;PVI.CTL_VIDEO_CHROME={contains:t=>t===control};
assert.equal(keyRoute(control,"Enter"),"local");
PVI.CTL_VIDEO_CHROME=null;
PVI.CNT=PVI.VID={};assert.equal(keyRoute(PVI.VID," "),"local");
assert.equal(keyRoute({}," "),"global");
PVI.CNT=PVI.IMG={};legacy.parentNode=PVI.DIV;legacy.contains=t=>t===control;
PVI.DIV.querySelector=()=>legacy;
assert.equal(keyRoute(control,"ArrowRight"),"local");
PVI.DIV.querySelector=()=>null;
PVI.CNT={contains:t=>t===control};PVI._managedVideo={element:PVI.CNT};
assert.equal(keyRoute(control,"ArrowRight"),"local");
PVI._managedVideo=null;
for(const shift of [false,true]){
    const n=shift?40:10;
    for(const [key,x,y,size] of [["ArrowLeft",-n,0,-n],["ArrowRight",n,0,n],["ArrowUp",0,-n,-n],["ArrowDown",0,n,n]])
        assert.deepEqual(json(PVI.pinKeyboardDelta(key,shift)),{x,y,size});
}
assert.equal(PVI.pinKeyboardDelta("Enter",false),null);
console.log("PASS: keyboard focus ownership, menu priority and shared movement increments");

 // Integration: an event-local descriptor avoids repeated player lookup, but
 // the next event must observe overlays appearing or disappearing.
PVI.state=4;PVI.pinned=false;PVI._managedVideo=null;PVI._actionsExpanded=false;
cfg.hz.popupLayout="minimal";
let reads=0,lookups=0,overlay=null;
const surface={getBoundingClientRect(){reads++;return rect(180,80,480,280);},querySelector(){lookups++;return overlay;}};
PVI.DIV=surface;PVI.TRG=surface;PVI.CTL=surface;
PVI.CTL_ACTION_WRAP=surface;PVI.CTL_ACTIONS=surface;
PVI.CNT=PVI.IMG=surface;
let cap=PVI.mediaCapabilities();
assert.equal(cap.kind,"image");
assert.equal(PVI.galleryInteractive(cap),false);
assert.equal(PVI.galleryContainsPoint(200,100,cap),true);
assert.equal(reads,1);assert.equal(lookups,1);
legacy.parentNode=surface;overlay=legacy;
cap=PVI.mediaCapabilities();
assert.equal(cap.kind,"legacyVideo");
assert.equal(PVI.galleryInteractive(cap),true);
assert.equal(PVI.galleryContainsPoint(200,100,cap),true);
assert.equal(lookups,2);
overlay=null;
assert.equal(PVI.mediaCapabilities().kind,"image");
assert.equal(lookups,3);
let shellReads=0,frameReads=0;
const frame={getBoundingClientRect(){frameReads++;return rect(180,80,520,300);}};
const shell={getBoundingClientRect(){shellReads++;return rect(180,80,480,280);},querySelector(){return frame;}};
PVI.CNT=shell;PVI._managedVideo={element:shell};
cap=PVI.mediaCapabilities();
assert.equal(PVI.galleryInteractive(cap),true);
assert.equal(PVI.galleryContainsPoint(510,290,cap),true);
assert.equal(shellReads,1);assert.equal(frameReads,1);
assert.equal(PVI.galleryContainsPoint(900,900,cap),false);
assert.equal(shellReads,2);assert.equal(frameReads,2);
PVI._managedVideo=null;
console.log("PASS: event-local capability reuse, fresh overlay detection and distinct geometry reads");

 // Captured grips keep pointer ownership over a native player and clean up.
{
    const handlers=new Map(), windowHandlers=new Map();
    let captured=null, moved=0, finished=0;
    const grip={
        setPointerCapture(id){captured=id;},
        hasPointerCapture(id){return captured===id;},
        releasePointerCapture(id){assert.equal(captured,id);captured=null;},
        addEventListener(type,fn){handlers.set(type,fn);},
        removeEventListener(type,fn){assert.equal(handlers.get(type),fn);handlers.delete(type);}
    };
    ctx.win={
        addEventListener(type,fn){windowHandlers.set(type,fn);},
        removeEventListener(type,fn){assert.equal(windowHandlers.get(type),fn);windowHandlers.delete(type);}
    };
    for(const reason of ["pointerup","pointercancel","lostpointercapture","blur","cancel","buttons"]){
        const end=PVI.bindCapturedPinGesture(grip,{pointerId:7},()=>moved++,()=>finished++);
        assert.equal(captured,7);assert.equal(handlers.size,4);
        const before=moved,previous=finished;
        handlers.get("pointermove")({pointerId:8,buttons:1});
        assert.equal(moved,before);
        handlers.get("pointermove")({pointerId:7,buttons:1});
        assert.equal(moved,before+1);
        if(reason==="blur")windowHandlers.get("blur")();
        else if(reason==="cancel")end();
        else if(reason==="buttons")handlers.get("pointermove")({pointerId:7,buttons:0});
        else {
            if(reason==="lostpointercapture")captured=null;
            handlers.get(reason)({pointerId:7});
        }
        assert.equal(captured,null);assert.equal(handlers.size,0);
        assert.equal(windowHandlers.size,0);assert.equal(finished,previous+1);
        end();assert.equal(finished,previous+1);
    }
}
console.log("PASS: pinned grip pointer capture, pointer isolation and cancellation");

 // Direct video download eligibility is independent of the active hover viewer.
{
    const a=source.indexOf("        pinnedDownloadSource: function (");
    const b=source.indexOf("        downloadPinnedCard: function (",a);
    assert(a>=0&&b>a);
    vm.runInContext("Object.assign(PVI,({"+source.slice(a,b)+"}));",ctx);
    const video={localName:"video",duration:30,src:"https://example.com/clip.mp4"};
    assert.equal(PVI.pinnedDownloadSource(video),video.src);
    video.currentSrc="https://cdn.example.com/clip.webm?token=fixture";
    assert.equal(PVI.pinnedDownloadSource(video),video.currentSrc);
    video.currentSrc="";
    for(const src of ["blob:https://example.com/live","https://example.com/live.m3u8?x=1","https://example.com/live.mpd","https://user:pass@example.com/clip.mp4"]){
        video.src=src;assert.equal(PVI.pinnedDownloadSource(video),null);
    }
    video.src="https://example.com/clip.mp4";
    video.duration=Infinity;assert.equal(PVI.pinnedDownloadSource(video),null);
    video.duration=30;video.mediaKeys={};assert.equal(PVI.pinnedDownloadSource(video),null);
    video.mediaKeys=null;video.srcObject={};assert.equal(PVI.pinnedDownloadSource(video),null);
    assert.equal(PVI.pinnedDownloadSource({localName:"img",src:"https://example.com/image.jpg"}),"https://example.com/image.jpg");
    assert.equal(PVI.pinnedDownloadSource(null),null);
}
console.log("PASS: direct pinned video download eligibility and stream exclusions");

 // Live video geometry is bounded and preserves aspect ratio.
{
    const r={left:100,top:50,width:320,height:180};
    const grow=PVI.liveVideoResizeSize(r,80,0,1000,800);
    assert.equal(grow.width,400);assert.equal(grow.height,225);
    const shrink=PVI.liveVideoResizeSize(r,-500,0,1000,800);
    assert(Math.abs(shrink.height-80)<1e-8);
    const bounded=PVI.liveVideoResizeSize(r,5000,5000,600,400);
    assert(bounded.width<=500 && bounded.height<=350);
    assert(Math.abs(bounded.width/bounded.height-320/180)<1e-8);
}
console.log("PASS: live video resize geometry");

 // Live player actions must target the actual video, not the SVG placeholder.
{
    const a=source.indexOf("        liveVideoFile: function (");
    const b=source.indexOf("        downloadCurrent: function (",a);
    assert(a>=0&&b>a);
    vm.runInContext("Object.assign(PVI,({"+source.slice(a,b)+"}));",ctx);
    const video=Object.assign(element(),{localName:"video",duration:30,currentSrc:"https://example.com/clip.mp4"});
    const bar=Object.assign(element(),{localName:"div",classList:{contains:c=>c==="vjs-control-bar"}});
    const progress=Object.assign(element(),{localName:"div",classList:{contains:()=>false}});
    const player=Object.assign(element(),{querySelector:()=>video,querySelectorAll:()=>[video,bar,progress],contains:t=>t===video||t===bar});
    const media={legacyPlayer:player};
    assert.equal(PVI.liveVideoFile(media),video);
    video.currentSrc="blob:https://example.com/stream";
    assert.equal(PVI.liveVideoFile(media),null);
    assert.equal(PVI.liveVideoFile({legacyPlayer:null}),null);
    PVI.fitLegacyVideoControls(player);
    assert.equal(video.style.values.width,"100%");
    assert.equal(bar.style.values.width,"100%");
    assert.equal(bar.style.values["overflow-x"],"auto");
    assert.equal(bar.style.values.display,undefined);
    assert.equal(progress.style.values.flex,"1 1 0");
    assert.equal(player.style.values.overflow,"hidden");
    PVI.DIV={querySelector:()=>player};player.parentNode=PVI.DIV;
    PVI.CNT=PVI.IMG={};PVI.state=4;PVI._managedVideo=null;
    PVI.CTL=null;PVI.CTL_VIDEO_CHROME=null;PVI._actionsExpanded=false;
    cfg.keys={hz_pin:"K"};ctx.parseHotkey=e=>e.key.toUpperCase();
    assert.equal(keyRoute(video,"k"),"pinVideo");
    assert.equal(keyRoute(bar,"k"),"pinVideo");
    assert.equal(keyRoute(video," "),"local");
    assert.equal(keyRoute(video,"ArrowRight"),"local");
    assert.equal(keyRoute(input,"k"),"local");
    assert.equal(keyRoute(focusedCard,"k"),"local");
    PVI.DIV.querySelector=()=>null;
    assert.equal(keyRoute({},"k"),"global");
    delete cfg.keys;
}
console.log("PASS: live video source eligibility, control bounds and configurable pin key");
