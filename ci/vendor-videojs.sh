#!/usr/bin/env bash
# Build-time only. Never downloads executable code from a browsing session.
set -euo pipefail
cd "$(dirname "$0")/.."
version=8.24.1
destination="${1:-vendor/videojs}"
# The digest must be independently reviewed and pinned before producing a bundle.
integrity="${VIDEOJS_EXPECTED_INTEGRITY:-}"
if [[ ! "$integrity" =~ ^sha512-[A-Za-z0-9+/]+={0,2}$ ]]; then
    echo "Missing reviewed Video.js SHA-512 integrity (VIDEOJS_EXPECTED_INTEGRITY)" >&2
    exit 1
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
npm pack "video.js@$version" --ignore-scripts --pack-destination "$tmp" >/dev/null
archive="$tmp/video.js-$version.tgz"
node -e 'const fs=require("node:fs"),crypto=require("node:crypto");const actual="sha512-"+crypto.createHash("sha512").update(fs.readFileSync(process.argv[1])).digest("base64");if(actual!==process.argv[2]){console.error("Video.js archive integrity mismatch");process.exit(1)}' "$archive" "$integrity"
tar -xzf "$archive" -C "$tmp"
node -e 'const p=require(process.argv[1]);if(p.version!==process.argv[2]||p.name!=="video.js")process.exit(1)' "$tmp/package/package.json" "$version"
mkdir -p "$destination"
cp "$tmp/package/dist/video.min.js" "$destination/"
cp "$tmp/package/dist/video-js.min.css" "$destination/"
cp "$tmp/package/LICENSE" "$destination/"
if [ -f "$tmp/package/NOTICE" ]; then cp "$tmp/package/NOTICE" "$destination/"; fi
if [ -d "$tmp/package/dist/font" ]; then cp -R "$tmp/package/dist/font" "$destination/"; fi
printf '%s\n' "$version" > "$destination/VERSION"
printf '%s\n' "$integrity" > "$destination/UPSTREAM-INTEGRITY"
(cd "$destination" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS && sha256sum -c SHA256SUMS)
echo "Prepared verified Video.js $version"
