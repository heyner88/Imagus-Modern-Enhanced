"use strict";
const assert = require("node:assert/strict");
const vm = require("node:vm");
const source = require("node:fs").readFileSync("includes/content.js", "utf8");
const PVI = {timers:{m_move:0}, galleryInteractive: c => c.ready};
let probes = 0;
PVI.mediaCapabilities = () => { probes++; return {ready:true}; };
const cancelled = [];
const win = {cancelAnimationFrame:id => cancelled.push(id)};
for (const [start,end] of [["pointerCapabilities","galleryInteractive"],["cancelMoveFrame","m_move_show"]]) {
    const methods = source.slice(source.indexOf("        "+start+": function"),
        source.indexOf("        "+end+": function"));
    vm.runInNewContext("Object.assign(PVI,({"+methods+"}));",{PVI,win});
}
for (const state of [null,0,1,2]) {
    PVI.state=state;
    assert.equal(PVI.pointerCapabilities(),null);
}
assert.equal(probes,0);
for (const state of [3,4]) {
    PVI.state=state;
    assert.equal(PVI.pointerCapabilities().ready,true);
}
assert.equal(probes,2);
PVI.cancelMoveFrame();
PVI.cancelMoveFrame();
assert.deepEqual(cancelled,[0]);
assert.equal(PVI.timers.m_move,null);
console.log("PASS: idle pointer events skip player lookup and stale movement frames cancel once");
