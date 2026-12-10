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
mkdir -p "$(dirname "$output")"
rm -f "$output"
(cd "$stage" && zip -q -r "$output" .)
unzip -t "$output"
unzip -l "$output" | grep -F 'vendor/videojs/video.min.js'
unzip -l "$output" | grep -F 'vendor/videojs/video-js.min.css'
unzip -l "$output" | grep -F 'vendor/videojs/LICENSE'
echo "Experimental bundle created: $output (player not enabled)"
