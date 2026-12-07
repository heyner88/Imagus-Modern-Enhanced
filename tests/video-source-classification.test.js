"use strict";
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../includes/content.js'), 'utf8');
const start = source.indexOf('        function sourceType(source) {');
const end = source.indexOf('        function trackIdentity(map, key) {', start);
assert(start > 0 && end > start);
const sandbox = { URL, win: { location: { href: 'https://www.reddit.com/r/test/' } } };
vm.runInNewContext(source.slice(start,end) + '\nthis.api={sourceType,previewInputType};',sandbox);
const {sourceType,previewInputType} = sandbox.api;
for(const [value, expected] of [
  ['blob:https://www.reddit.com/uuid','blob'],
  ['https://v.redd.it/a/DASH_720.mp4','https'],
  ['http://example.com/video.mp4','http'],
  ['data:video/mp4;base64,AA==','data'],
  ['', 'missing'],
  [null, 'missing'],
  ['mailto:abc@example.com', 'other'],
]) assert.equal(sourceType(value),expected);
assert.equal(previewInputType(['https://example.com/a']), 'array');
assert.equal(previewInputType({URL:'https://example.com/a'}), 'descriptor');
assert.equal(previewInputType(undefined), 'missing');
assert.equal(previewInputType('blob:https://www.reddit.com/id'), 'blob');
for(const part of ['playerSourceTypes: typeCounts', 'previewInputTypes: typeCounts', 'playerSourceType: v.playerSourceType', 'previewInputType: v.previewInputType', 'diagnosticVersion: "video-v1.5"']) assert(source.includes(part),part);
console.log('PASS video source classification (16 assertions)');
