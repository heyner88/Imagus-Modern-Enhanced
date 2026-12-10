"use strict";
const assert=require("node:assert/strict");
const api=require("../includes/managed-video.js");
assert.deepEqual(api.sourceDescriptor("https://example.com/video.mpd?token=abc"),{src:"https://example.com/video.mpd?token=abc",type:"application/dash+xml"});
assert.deepEqual(api.sourceDescriptor("https://example.com/live.M3U8"),{src:"https://example.com/live.M3U8",type:"application/x-mpegURL"});
for(const url of [null,{}, "blob:https://example.com/a.mpd","https://u:p@example.com/a.mpd","https://example.com/a.mp4","javascript:alert(1)","/a.mpd"]) assert.equal(api.sourceDescriptor(url),null);
for(const [url,type] of [
 ["https://example.com/play?token=a%2Fb#mpd","application/dash+xml"],
 ["https://example.com/stream?signature=x%26y#M3U8","application/x-mpegURL"]
]) assert.deepEqual(api.sourceDescriptor(url),{src:url,type});
for(const url of ["https://example.com/watch?src=https://other.test/a.m3u8",
 "https://example.com/player#https://other.test/a.mpd","https://example.com/a.mp4#mpd",
 "https://example.com/a.jpg#m3u8","https://u:p@example.com/play#mpd","blob:https://example.com/play#mpd"])
 assert.equal(api.sourceDescriptor(url),null);
let count=0,disposed=0;
const doc={createElement(tag){return {tag,ownerDocument:doc,children:[],appendChild(c){if(c.parent)c.parent.children=c.parent.children.filter(x=>x!==c);this.children.push(c);c.parent=this;},remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null;}};}};
const host=doc.createElement("div"),card=doc.createElement("div");card.isConnected=true;
global.videojs=(video,options)=>({src(s){this.source=s;},volume(v){this.level=v;},isDisposed(){return false;},dispose(){disposed++;}});
const wrapped=api.create(host,"https://example.com/video.mpd",{volume:.4});count++;
assert.equal(wrapped.player.level,.4);
assert.equal(wrapped.moveTo(card),true);
assert.equal(host.children.length,0);
assert.equal(card.children[0],wrapped.element);
wrapped.dispose();wrapped.dispose();
assert.equal(disposed,1);assert.equal(card.children.length,0);assert.equal(wrapped.moveTo(host),false);
delete global.videojs;
assert.equal(api.create(host,"https://example.com/video.mpd"),null);
console.log("PASS: managed streaming classification, move and single disposal");
