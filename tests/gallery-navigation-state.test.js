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
