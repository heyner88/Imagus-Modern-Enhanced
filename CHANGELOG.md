# Imagus Modern Enhanced 0.13.0

- Choose Quality (160 ms), Balanced (80 ms) or Performance (no popup animations). Manual combinations appear as Custom. The hover delay remains independent.
- Preserve queued downloads, report start failures and avoid interfering with other downloads. Resolve file suffixes from the path or MIME type before using the fallback.
- Restore public Flickr photo previews for the affected bundled rule without replacing customized rules.
- Skip inactive player lookups and cancel pending movement frames when closing the preview.

---

# Imagus Modern Enhanced 0.12.10 Stable

Interaction and reliability release. See RELEASE-NOTES.md for qualification and known limitations.

## Changes
- Unified media capabilities, pinning policy, pointer routing, drag lifecycle and keyboard interaction handling.
- Improved gallery navigation and compact preview actions.
- Dedicated move and resize controls for independent and live pinned videos.
- Responsive community Video.js controls and restored configurable pin shortcut.
- Direct video download, open and copy actions when an eligible source is available.
- Reduced duplicate media classification and geometry reads within hover events.
- Extended automated regression coverage for interaction ownership and resource cleanup.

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

See RELEASE-NOTES.md for qualification, installation and manual testing.

---

# Imagus Modern Enhanced 0.12.8 Stable

Promoted from RC1 on December 8, 2026, after all nine owner-reported manual checks passed. Release metadata and documentation only; runtime unchanged. Firefox MV2; unchanged Gecko ID and permissions. The v0.12.7 stable tag remains unchanged.

## Changes
- Validate incoming Sieve repository payloads and remote HTTP status; retain installed rules on failed updates.
- Compile candidates before storage and activate after successful writes; serialize preference saves.
- Retain up to five distinct recovery snapshots, including protected-rule metadata for new backups.
- Sieve Recovery panel: list, confirm restore, preserve undo snapshot, export ordinary Sieve JSON.
- Preserve the original image-loading pipeline; the preload experiment did not demonstrate consistent gains.


---

# 0.12.7 Stable — Release metadata promotion

Promoted from validated 0.12.7-rc1. Runtime code unchanged; see RELEASE-NOTES.md for the qualification scope and known limitations.

# 0.12.7-dev12 — Hover target-switch audit and explicit image sample denominators

This is an **experimental diagnostics-focused release**, based on dev11. It does not change source image resolution, compression, video playback, Sieve rules or general hover behavior. Existing Balanced/Responsive opt-in tests remain available. The stable 0.12.6 release is unchanged.

- **Hover target-switch audit:** `mediaProfiler.hoverSwitchAudit` counts transitions between different matched hover targets while a pending hover exists. It classifies the elapsed time in `<150`, `150–499`, and `500+ ms` bands, and reports `pendingAtSwitch`. No element identities, URLs, or coordinates are exported. **These are proxies, not evidence of user intent or accidental previews.** A switch after a preview begins may not be observed if the previous matching-hover record has already been cleared.
- **Fresh-image denominators:** each `imageBucketTimings` entry exposes `freshReadySamples` and `freshWithoutReadySamples` separately from `freshSamples`, avoiding the incorrect assumption that every fresh preview has a measured set-to-ready interval.
- **Slow readiness prevalence:** `freshReadyAtLeast500Ms` and `freshReadyAtLeast500Pct` use only measured fresh-readiness samples as their denominator. The existing timing histogram is retained.
- **Privacy/safety:** all observations are capture-only and aggregated; there are no extra requests, preloads, media substitutions, or persistent preference changes.

## Suggested tests

On Flickr and Wikimedia, run separate Fast, Balanced and Responsive captures (with the explicitly selected idle-delay override for experimental caps). Use similarly sized image sets, and report perceived unwanted previews separately from `cancelled` and `hoverSwitchAudit` counts. Export JSON once per capture. For Wikimedia 12+ MP images, compare `freshReadySamples`, `freshWithoutReadySamples`, `freshReadyAtLeast500Pct` and full preview latency.

## Validation

Run `node tools/verify-release.js` and `node tests/hover-intent-v12.test.js`. Firefox runtime behavior still needs live testing.

---

# 0.12.7-dev11 — Cancellation-stage audit and large-image readiness distributions

This release adds **capture-only**, site-independent diagnostics. Media loading, selected sources, hover caps, Sieve rules, quality, and playback remain as in dev10. The 0.12.6 stable release remains unchanged.

- `mediaProfiler.cancellationAudit.byReason` counts replaced/hidden/reset/failed attempts.
- `.byStage` separates resolving/setup, waiting for media to become ready, and ready-awaiting-display. `.afterLoadMs` and `.afterHoverMs` show coarse elapsed-time bands. These **cannot prove an unwanted preview**; they are observational cancellation proxies.
- `mediaProfiler.imageBucketTimings.*.freshReadyHistogramMs` counts fresh image set-to-ready times in 6 bins (under 100 ms, 100–249, 250–499, 500–999, 1000–1999, 2000+); `freshReadyOver1000Ms` counts long waits. Fresh means a measured hover interval of at least 5 ms, **not** a confirmed cold download.
- No new network calls, media URL identifiers, image processing, or source downgrades. Byte-size timing remains best-effort and cross-origin limited.

**Test:** In a separate Firefox profile, capture a fresh session for Fast, Balanced with optional idle override, and Responsive with optional idle override on Flickr, Wikimedia and Reddit. Export each JSON and also report whether preview popups felt unwanted or any videos failed. `cancelled` is not by itself an unintended-popup metric. Stop capture to restore normal preferences.


---

# 0.12.7-dev10 — Opt-in idle-delay test and fresh-image diagnostics

- Added opt-in per-capture idle-only delay override for Balanced and Responsive modes.
- Added fresh-hover and resource-observability per-resolution image buckets.
- Changed media profiler marker to media-v1.3.

# Changelog

## 0.12.7-dev9 — Explain hover exclusions & profile image readiness by size

- Expanded controlled hover A/B diagnostics to count all ordinary/special timer decisions and export fixed-vocabulary exclusion reasons, without target URLs.
- Fixed over-conservative global `waitHide` eligibility exclusion: normal hovers may participate in diagnostic hover caps while actual hide/animation transitions continue using their configured delay.
- Image-size bucket aggregates now include average/max set-to-ready and average load-to-visible timing; quality and source selection remain unchanged.
- Existing tests preserved; new dev9 validation covers capped and excluded delay paths plus 12+ MP aggregation.

## 0.12.7-dev8 — Cross-site hover experiment + media profiling

- Preserved dev8 diagnostics and hover test modes; previous dev8 changes remain available.
