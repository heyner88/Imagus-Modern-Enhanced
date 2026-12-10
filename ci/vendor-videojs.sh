#!/usr/bin/env bash
# Build-time only. Never downloads executable code from a browsing session.
set -euo pipefail
cd "$(dirname "$0")/.."
version=8.24.1
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
npm pack "video.js@$version" --ignore-scripts --pack-destination "$tmp" >/dev/null
tar -xzf "$tmp/video.js-$version.tgz" -C "$tmp"
node -e 'const p=require(process.argv[1]);if(p.version!==process.argv[2]||p.name!=="video.js")process.exit(1)' "$tmp/package/package.json" "$version"
mkdir -p vendor/videojs
cp "$tmp/package/dist/video.min.js" vendor/videojs/
cp "$tmp/package/dist/video-js.min.css" vendor/videojs/
cp "$tmp/package/LICENSE" vendor/videojs/
if [ -f "$tmp/package/NOTICE" ]; then cp "$tmp/package/NOTICE" vendor/videojs/; fi
# The upstream stylesheet may use a font file relative to dist.
if [ -d "$tmp/package/dist/font" ]; then cp -R "$tmp/package/dist/font" vendor/videojs/; fi
printf '%s\n' "$version" > vendor/videojs/VERSION
echo "Prepared Video.js $version; review upstream license notices and asset hashes before packaging."
