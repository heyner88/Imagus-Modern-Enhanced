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

In Developer diagnostics, select Balanced or Responsive, explicitly check the temporary idle-only delay override, and start capture. Stop capture to return to configured behavior. The override is disabled by default; saved preferences, media quality, and playback are untouched. Image bucket timings now distinguish fresh from immediate/unmatched previews and report observable resource-timing counts. These measurements do not separately measure decode and network transfer.

# Imagus Modern Enhanced 0.12.7-dev9 — Hover eligibility & heavy-image profiling

Development build for Firefox testing in a separate profile; 0.12.6 stable is unchanged.

## What changed

- Diagnostic-only hover reason counters (`mediaProfiler.hoverExperiment.observed`, `excluded`, `noShorteningNeeded`) distinguish ordinary delays from special hide/animation transitions, idle-delay configuration, short custom delays, and long custom delays.
- Balanced (250 ms) and Responsive (150 ms) test caps may apply to **ordinary** hovers even when the global `waitHide` option is enabled, but **never** during an actual hide/animation transition. All other special/idle delay paths are preserved. The caps are active only during an opt-in diagnostic session.
- `mediaProfiler.imageBucketTimings` reports preview count, average/max set-to-ready time, and average load-to-visible time for <1 MP, 1–4 MP, 4–12 MP, and 12+ MP images. This is readiness latency, not isolated network download/decode time.
- Version marker: `mediaProfilerVersion: media-v1.2`.
- No change to selected media, original quality, video playback, Sieve resolution rules, or fetch volume.

## Test procedure

1. Test the same image gallery with a fresh **Fast Resolver** capture, then **Balanced Hover**, then **Responsive Hover**. Export diagnostic JSON separately for each mode.
2. Inspect `mediaProfiler.hoverExperiment.observed`, `.eligible`, `.shortened`, and `.excluded`. If `excluded.idleDelayConfigured` dominates, your idle-delay preference is being respected and the hover experiment will intentionally not override it.
3. Compare `mediaProfiler.hoverTiming.fresh`, `cancelled`, `universalAudit.paths`, and `mediaProfiler.imageBucketTimings` by bucket. Do not equate `immediateOrUnmatched` with a confirmed cache hit.
4. For 12+ MP images on Wikimedia, compare `avgSetToReadyMs`; check whether sample sizes and image selection differ. `transferBytes`/resource timing can be unavailable or describe earlier resource loads.
5. Stop diagnostic capture to restore original timing behavior. Report accidental previews and any playback regressions.
