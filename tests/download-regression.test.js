"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {test} = require("node:test");
const source = fs.readFileSync("js/app_bg.js", "utf8");
const hz = JSON.parse(fs.readFileSync("defaults.jsn")).hz;

function setup(download, fetch) {
    const context = vm.createContext({
        window: {}, URL, AbortSignal, fetch, console, setTimeout, clearTimeout,
        browser: {downloads: {download}},
    });
    vm.runInContext(source.slice(source.indexOf("var performSaveURI =")), context);
    return context;
}

function item(name, filename = "photo.{extension}") {
    return {url: "https://example.org/png/" + name, filename,
        ext: "jpg", mimetoext: JSON.stringify(hz.ext2), priorityExt: hz.ext};
}

test("resolve only final suffixes or MIME types and never duplicate extensions", async () => {
    const names = [];
    const ctx = setup(async options => names.push(options.filename),
        async () => ({ok:true, headers:{get:() => "image/webp; charset=binary"}}));
    for (const details of [item("a.PNG?name=.gif"), item("a.avif", "a.avif"),
        item("a.bmp", "a.bmp"), item("a.webm"), item("view?img=.gif"),
        item("a.gif", "many.dots.in.title"), item("a.png", "")]) {
        await new Promise(resolve => ctx.performSaveURI(details, resolve));
    }
    assert.deepEqual(names, ["photo.png", "a.avif", "a.bmp", "photo.webm",
        "photo.webp", "many.dots.in.title.gif", undefined]);
});
