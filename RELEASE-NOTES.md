# Imagus Modern Enhanced 0.13.0

Firefox MV2 release with Quality, Balanced and Performance presets in Appearance → Popup effects. New installations start with Balanced (80 ms). Existing settings are preserved. The extension ID and permissions are unchanged.

## Changes
- Choose Quality (160 ms), Balanced (80 ms) or Performance (no popup animations). Manual combinations appear as Custom. The hover delay remains independent.
- Preserve queued downloads, report start failures and avoid interfering with other downloads. Resolve file suffixes from the path or MIME type before using the fallback.
- Restore public Flickr photo previews for the affected bundled rule without replacing customized rules.
- Skip inactive player lookups and cancel pending movement frames when closing the preview.

## Qualification
The [full qualification run](https://github.com/heyner88/Imagus-Modern-Enhanced/actions/runs/52047431863) passed all 14 jobs across seven suites on the runtime merged in #117. The [profile comparison](https://github.com/heyner88/Imagus-Modern-Enhanced/actions/runs/52047500221) used three Ubuntu runners with rotated order and headless Firefox 161.0. Each runner measured 24 active cycles per preset and 12 separate timing samples on local 1024 × 768 images.

| Preset | CPU (% of one core) | PSS (MiB) | First visible (ms) | Full opacity (ms) |
| --- | ---: | ---: | ---: | ---: |
| Quality | 44.0 | 582.9 | 332 | 482 |
| Balanced | 36.0 | 596.4 | 332 | 399 |
| Performance | 21.4 | 590.4 | 315 | 315 |

CPU and proportional memory describe the Firefox process tree. Values are medians across runners, using the combined active CPU time and the mean of the two active block PSS medians per runner. Timing medians start at mouseover and include the hover delay. Remote images, hardware acceleration and host load can change the results. No consistent RAM reduction was observed.

## Installation
Export preferences and Sieve rules first. Test the unsigned candidate in a separate Firefox profile via about:debugging. Persistent distribution requires signing. Public Flickr metadata may expose a smaller image than the original. Stream manifests and protected media remain outside direct download support.

---

# Imagus Modern Enhanced 0.12.10 Stable

Firefox MV2 interaction and reliability release prepared from qualified commit 86fd521e4ccbaa4da12616bfe52fc6beb05b53ee. This release preparation changes metadata and documentation only. Gecko ID, permissions, saved preferences and default Adaptive Hover behavior are unchanged.

## Changes
- Unified media capabilities, pinning policy, pointer routing, drag lifecycle and keyboard interaction handling.
- Improved gallery navigation and compact preview actions.
- Dedicated move and resize controls for independent and live pinned videos.
- Responsive community Video.js controls and restored configurable pin shortcut.
- Direct video download, open and copy actions when an eligible source is available.
- Reduced duplicate media classification and geometry reads within hover events.
- Extended automated regression coverage for interaction ownership and resource cleanup.

## Qualification
PR #109 and its post-merge Firefox validation passed; the owner reported that the corrected interactions appeared to work. This is an overall report, not a separately recorded pass for every manual checklist item.

[Full performance qualification](https://github.com/heyner88/Imagus-Modern-Enhanced/actions/runs/48708096185) completed all 14 jobs across seven suites. In the controlled resolver comparison, repeated POST median latency was 126 ms versus 1 ms and concurrent identical GET requests fell from 30 to 10. The hover benchmark recorded a 330 ms baseline and 279 ms Adaptive median for sustained local hover. These comparisons use the benchmark's reference or mode, not necessarily 0.12.9, and do not establish universal speedups. Large-page dynamic mutation measurements at 10,000 links were 61 ms reference, 106 ms candidate Off and 63 ms candidate Adaptive; whole-browser RSS was approximately 1449, 1478 and 1516 MiB respectively on separate runners. All jobs passed, but informational metrics are not universal regression gates. Final release packaging CI remains required.

## Known limitations
Community Video.js deprecated mouse APIs and detached-element warnings remain under investigation. Direct downloads depend on an eligible video file; streaming manifests, blob sources and protected media are not supported by the direct-download action. Real-world CPU and memory improvements are not independently established.

## Install and rollback
Export preferences and Sieve rules first. Download the successful release Firefox candidate artifact, extract the outer ZIP and load the inner extension ZIP using about:debugging#/runtime/this-firefox > Load Temporary Add-on. Use a separate profile for testing. Unsigned temporary installation disappears on restart; persistent installation requires signing. The existing extension ID means this is an upgrade, not a companion install. The exact original 0.12.9 stable source is preserved in [archive/0.12.9-stable](https://github.com/heyner88/Imagus-Modern-Enhanced/tree/archive/0.12.9-stable), commit a164fe47028775ce4938918f7fa51ff6d0ef94c8.

---

# Imagus Modern Enhanced 0.12.9 Stable

Firefox MV2 performance and reliability stable release, promoted from RC1 on December 9, 2026 following successful owner-reported daily-use testing. Stable promotion changes release metadata and documentation only. Existing Gecko ID, permissions and default Adaptive Hover setting (off) are unchanged. The 0.12.8 stable release remains available.

## Changes
- Optional Adaptive Hover production delay cap for eligible ordinary hovers.
- Share in-flight eligible resolver GET requests while preserving caller-specific results.
- Use bounded candidate and preload caches; stop link-rule scanning at the first eligible Sieve rule.
- Drain preload queues with indexed FIFO consumption, release consumed references and avoid overlapping mutation subtree scans.
- Cancel superseded hover movement callbacks and pending movement work on hide/reset.
- Avoid redundant synchronous media geometry reads.
- Preserve existing tests; expensive performance suites now run on demand.

## Automated qualification
The production tree before RC metadata changes passed PR #51's ten workflows; PR #52 passed the three automatic workflows. Full performance qualification on main (commit e665fdc3a2b65b5913053887a7f4beb7397c5522, run 48368106967) passed all 14 jobs across seven suites. Concurrent same-URL GET requests fell from 30 to 10 in the controlled resolver test. At 10,000 gallery links, Adaptive ON dynamic image median was approximately 470 ms versus 472 ms stable; static image median was 571 ms versus 510 ms stable. These are synthetic observations on separate runners, not guaranteed real-world speedups. RC1 passed Firefox validation, reset lifecycle and cache policy checks (runs 48373318835, 48373318818 and 48373318815). The owner reported successful extended daily-use testing on December 9, 2026: images felt faster and more responsive with Adaptive Hover enabled; video responsiveness felt broadly unchanged. The owner subsequently confirmed the build worked great and authorized moving forward. These are subjective owner observations, not independently reproduced measurements or individual checklist confirmations. Stable packaging validation remains required.

## Install and rollback
Export preferences and Sieve rules; keep the 0.12.8 stable package. Download the firefox-candidate artifact from the stable promotion pull request's successful Firefox validation run, extract the outer artifact ZIP and then the extension ZIP. In a separate Firefox test profile, open about:debugging#/runtime/this-firefox, choose Load Temporary Add-on and select manifest.json. The unsigned temporary install disappears on restart; persistent installation requires appropriate signing. The unchanged Gecko ID means this is an upgrade, not a companion installation in the same profile.

## Manual qualification checklist (reference)
- [ ] Ordinary image hover and rapid target switching: no unwanted or stale previews.
- [ ] Flickr and Wikimedia large images: original media quality and responsive previews.
- [ ] Reddit images, galleries, native videos, and infinite scroll: correct resolution, playback and cleanup.
- [ ] Pinned previews, dragging, full zoom, keyboard shortcuts and video controls.
- [ ] Adaptive Hover OFF then ON with normal saved delay: compare responsiveness and unwanted previews; restore preferred setting.
- [ ] Preloading, if used: verify dynamic additions and disabling/re-enabling.
- [ ] Sieve update, protected rules, recovery restore/undo and export (test profile with backup).
- [ ] Normal browsing with diagnostics off, settings persistence and no recurring extension errors.

The checklist is retained as reference for future regressions; individual items were not separately reported as passed. No mandatory diagnostic captures. Stable promotion is based on the owner's overall successful daily-use qualification and the automated RC checks.

---

# Imagus Modern Enhanced 0.12.8 — Stable release notes

Promoted from RC1 after the project owner reported all nine manual Firefox qualification checks passed on December 8, 2026. Stable promotion modifies release metadata and documentation only. Firefox MV2; unchanged Gecko ID and permissions. The v0.12.7 stable tag remains unchanged.

## Changes
- Validate incoming Sieve repository payloads and remote HTTP status; retain installed rules on failed updates.
- Compile candidates before storage and activate after successful writes; serialize preference saves.
- Retain up to five distinct recovery snapshots, including protected-rule metadata for new backups.
- Sieve Recovery panel: list, confirm restore, preserve undo snapshot, export ordinary Sieve JSON.
- Preserve the original image-loading pipeline; the preload experiment did not demonstrate consistent gains.

## Qualification
Pre-RC PR #15 passed Firefox validation and image benchmarks (runs 47962264954 and 47962264952). Real Firefox verified installation, 24 MP preview, cancellation, restoration, undo, export payload, five-snapshot retention and protected metadata restoration. The test measured 3,972,631 serialized bytes for the selected Sieve storage keys, not browser quota usage. RC1 also passed its own Firefox validation and image benchmark (47967890614, 47967890688) and post-merge Firefox validation (47971658675). Stable packaging requires its own CI.

## Limitations
Export contains rules only; protection metadata is retained locally. The owner reported successful manual export and live-site checks. Automated OS-level download, quota exhaustion, stale edits in multiple settings tabs, direct storage writes and exhaustive third-party resolver compatibility are not fully qualified. No claim of speed improvement. Unsigned stable source ZIP; temporary install disappears on restart.

## Manual qualification and installation
The owner reported passing ordinary hovering, Flickr, Wikimedia above 12 MP, Reddit images/galleries/videos, preview controls, Sieve updates and protected rules, recovery restore/undo, backup export, and settings persistence/normal browsing. These are owner-reported results, not independently reproduced manual tests. Keep the 0.12.7 stable package and export preferences/rules before upgrading. For temporary installation use about:debugging and select manifest.json in the extracted ZIP. Persistent installation requires appropriate Firefox signing. The same Gecko ID means this is not a separately installable companion in the same profile.

---

# Imagus Modern Enhanced 0.12.7 — Stable release notes

## Release decision

Promoted from 0.12.7-rc1 after the user reported successful completion of seven hands-on Firefox qualification checks (ordinary hovering; Flickr; Wikimedia images above 12 MP; Reddit/Sieve/videos; pinning, dragging, closing and shortcuts; optional mode restoration; normal browsing with diagnostics off). All 12 packaged Node regression test files and the release verifier passed again for this stable artifact.

The stable build changes **release metadata and documentation only** from RC1. Runtime JavaScript, HTML, CSS, localization, and media behavior are byte-for-byte identical to RC1.

## Shipped behavior

- Preserves existing Fast Resolver and asynchronous Sieve-related optimization work validated through the preceding development iterations.
- Default saved hover timing, idle-only delay behavior, image/video source selection, and user options are unchanged by release packaging.
- Diagnostic-only Balanced Hover (250 ms) and Responsive Hover (150 ms) modes remain **opt-in** with explicit capture and temporary idle-delay override. These modes are not production defaults and cease when capture stops.
- Preserves original selected media quality; does not add speculative network requests, resizing, compression, or video transcoding.

## Known limitations

- Hover target-switch auditing can undercount transitions; do not use it as definitive evidence of unintended previews.
- Resource Timing is frequently unavailable for cross-origin media; image set-to-ready time does not separate network loading and decoding.
- Real-world qualification was user-reported and was not reproduced by automated Firefox tests in this environment.
- Firefox extension installations may require a signed XPI for persistent installation; this ZIP is the source package, not a Mozilla-signed distribution.

## Installation and rollback

Back up extension preferences. Confirm the existing stable package 0.12.6 remains available before migrating. This build keeps the same Gecko extension ID (`imagus-modern-enhanced@yourdomain.com`) as 0.12.6; it is intended as an upgrade, not an independently installable companion. Validate deployment method (temporary addon versus signed distribution) for the target Firefox environment. If issues arise, restore the 0.12.6 package/settings in a controlled manner; Firefox does not guarantee an automatic in-place downgrade.
