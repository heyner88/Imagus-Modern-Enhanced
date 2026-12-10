#!/usr/bin/env bash
# Experimental package only; the standard release workflow is unchanged.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
output="${1:-dist/imagus-videojs-candidate.zip}"
case "$output" in /*) ;; *) output="$root/$output";; esac
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
# Refuse to package a library whose upstream archive was not reviewed.
bash ci/vendor-videojs.sh "$stage/vendor/videojs"
git archive HEAD -- . ':!.github' ':!ci' ':!vendor/videojs' | tar -xf - -C "$stage"
# Only this explicitly experimental artifact enables the managed engine.
node - "$stage/manifest.json" <<'NODE'
const fs=require("node:fs"), file=process.argv[2];
const manifest=JSON.parse(fs.readFileSync(file,"utf8"));
const entry=manifest.content_scripts.find(s=>s.js&&s.js.includes("includes/content.js"));
if(!entry) throw Error("Missing hover content script");
entry.js.unshift("includes/managed-video.js");
manifest.web_accessible_resources=[...(manifest.web_accessible_resources||[]),"managed-player.html"];
manifest.content_security_policy="script-src 'self'; object-src 'self'; worker-src 'self' blob:; media-src 'self' blob: http: https:";
fs.writeFileSync(file,JSON.stringify(manifest,null,2)+"\n");
NODE
mkdir -p "$(dirname "$output")"
rm -f "$output"
(cd "$stage" && zip -q -r "$output" .)
unzip -t "$output"
unzip -l "$output" | grep -F 'vendor/videojs/video.min.js'
unzip -l "$output" | grep -F 'vendor/videojs/video-js.min.css'
unzip -l "$output" | grep -F 'vendor/videojs/LICENSE'
echo "Experimental bundle created: $output (experimental managed hover enabled)"
