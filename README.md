# Imagus Modern Enhanced 0.13.0

Firefox MV2 release with Quality, Balanced and Performance presets in Appearance → Popup effects. New installations start with Balanced (80 ms). Existing settings are preserved. The extension ID and permissions are unchanged. See [release notes](RELEASE-NOTES.md) for validation and installation.

---

# Imagus Modern Enhanced 0.12.10 Stable

Firefox MV2 interaction and reliability release. Unified image and video interaction handling, improved pinned video controls and expanded regression coverage. See RELEASE-NOTES.md for qualification and installation. Previous stable source preserved in archive/0.12.9-stable. Release packaging validation pending.

---

# Imagus Modern Enhanced 0.12.9 Stable

Firefox MV2 performance stable release, promoted from RC1 following successful owner-reported daily-use testing. See RELEASE-NOTES.md for changes, installation and manual qualification. Adaptive Hover remains optional and disabled by default. The 0.12.8 stable release is unchanged.

---

# Imagus Modern Enhanced 0.12.8 Stable

Firefox stable source release focused on Sieve reliability, promoted from RC1 following successful automated and owner-reported manual qualification. See RELEASE-NOTES.md for changes, qualification, installation and limitations. The 0.12.7 stable tag is unchanged.

---

# Imagus Modern Enhanced 0.12.7 Stable

This is the stable source package promoted from 0.12.7-rc1 after reported Firefox qualification. The hover experiment remains diagnostics-only, not enabled as a new default. See RELEASE-NOTES.md.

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

# Imagus Modern Enhanced 0.12.6 — Personal Stable

Promoted from RC1 after successful everyday Firefox testing by the project owner on November 16, 2026.

## Included
- Optional persistent Fast Resolver (50 ms) for eligible resolver requests.
- Runtime-only async `REDDIT_post` overlay with exact-source compatibility check and fallback if the community updates the rule.
- Optimization dashboard and opt-in developer diagnostics.
- Node.js regression tests for the optimization layer.

The upstream Sieve rules remain stored unchanged by the overlay. Fast Resolver stays optional.

## Install in a test profile
1. Extract the ZIP.
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Choose **Load Temporary Add-on** and select `manifest.json`.
4. Open extension options → Info → Optimization dashboard.
5. Check the overlay status and enable Fast Resolver if desired.

**Important:** This is a personal-use stable code snapshot, not a signed Firefox release. Temporary add-ons loaded using `about:debugging` disappear on browser restart. For an ordinary persistent installation, Firefox's add-on signing requirements apply. The inherited placeholder Gecko ID (`imagus-modern-enhanced@yourdomain.com`) has not been changed to avoid an untested identity migration; it should be replaced as part of any future signing/publication work.

## Test
`node tests/optimization-layer.test.js`

Also exercise Reddit images, galleries and videos, pinned previews, another website, and Sieve updates after future changes.

## Rollback
Keep RC1 / Optimization Layer v3 and an export of your Sieve rules. If a regression appears, disable Fast Resolver or the Reddit overlay in settings first. To roll back the entire extension, remove this temporary add-on and load the previous known-good build in the test profile.
