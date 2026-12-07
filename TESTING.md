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

## Imagus Modern Regression Checklist

### Automated Pin and Sieve Checks

Run `node --test tests/core.test.cjs tests/sieve-search.test.cjs` and
`python tools/firefox-regression.py`.
The Firefox runner requires an installed Firefox (override with `FIREFOX_BIN`),
uses an isolated temporary headless profile, and temporarily installs this source
directory. It writes reports and screenshots under `test-results/`.

Coverage includes DOM and core checks, and an installed-extension
smoke flow: first-open sieve loading, settings save, real pointer hover, K pinning,
dragging, two independent pins, window resize and individual close. DOM unit flows
use a stub message transport; the installed-extension flow uses actual extension
scripts, messaging and storage against localhost image fixtures. Live authenticated
sites, clipboard permissions and actual downloaded files are outside this suite.

### Image Pinning

1. Hover an image and press the configured pin key (K by default).
2. Move outside the popup to leave an independent pinned card, then hover another image.
3. Drag a card and click a covered card to bring it forward. Dragging must stop on
   mouse release, window focus loss, closing the card, or disabling the extension.
4. Resize the window; every pinned card and its close button should stay reachable.
5. Tab to a card: arrow keys move it, Shift+arrow moves it farther, and Escape closes it.
6. Check configured toolbar ordering and verify zoom, fit, full view and restore.
7. Download a pinned image after hovering a different image; its filename should
   use the pinned image's original caption and the configured download template.

### Sieve Editor Improvements

1. Search a name containing brackets using the default literal search. Also search
   URL patterns and verify notes are excluded; pasting text must update results.
2. Enable Regular expression and enter `[`. An inline error should appear, with
   the previous results preserved. Correct the expression and check recovery.
3. Filter enabled or disabled rules. With no selection, Disable/Delete affect only
   visible rules. An explicit selection takes precedence, even if some selected
   rules are hidden. Delete requires Save afterward.
4. Use Enter/Space to open a rule and F2 to rename it. Bulk toolbar actions should
   also work with the keyboard. Rule forms are created only when opened.
5. Enter an invalid link, image or resolver regex. Save must be blocked and the
   offending field focused. Disabled rules may retain invalid patterns. Validation
   does not run rule scripts.
6. Test a failed remote update: existing rules must remain in the editor with an
   error message. Save waits for a pending update to finish.
7. On a successful update, unsaved edits and protected custom rules should survive.
   Review the updated rules and click Save. Advanced comparison must retain other
   rules and reject duplicate names until a choice is made.

### Resolve Flow
1. Open a normal image link and hover to confirm popup appears.
2. Open a gallery (for example Reddit multi-image post) and confirm album navigation works.
3. Verify no endless spinner when moving quickly across multiple gallery items.

### Background Sleep Fallback
1. Keep a tab idle for a while, then trigger a new hover resolve.
2. Confirm resolve still completes after background wake.
3. In `Info -> Diagnostics`, verify fallback counters remain low during normal use.

### Lazy Frame Sieve Loading
1. Open a page with one or more iframes and move over ordinary page content first.
2. In `Info -> Diagnostics`, confirm `helloDeferred` increases without a full sieve request.
3. Hover an image or media link in the main page and inside an iframe.
4. Confirm the popup still appears and `helloFull` increases only when a frame needs the sieve.

### Sieve Safety
1. Keep `Trusted remote sieve only` disabled and run manual sieve update.
2. Enable `Trusted remote sieve only` with an invalid hash and verify save is blocked.
3. Enable it with a valid 64-char hash and verify update only succeeds on match.
4. If update fails, run self-check and verify extension still has loaded sieve rules.

### Diagnostics
1. `Refresh snapshot` shows counters and `resolveLRUSize`.
2. Toggle `Enable debug mode` and confirm `recentEvents` appear in snapshot.
3. Run `Self-check` and verify:
   - `bgReady`, `prefsLoaded`, `sieveLoaded`, `ok`
   - `activeTabProbe` returns `ok` with latency
   - permissions status is reported

### Performance Controls
1. Set `Resolver cache size (entries)` to a lower value (for example 200), save, reload.
2. Trigger many resolves and confirm diagnostics `resolveLRUMax` matches saved value.

### Rule Tester
1. Open `Info -> Rule tester` and enter a known image or page URL.
2. Confirm the output lists matching rule indexes, link/image match type, captures, and target template.
3. Test a URL that should not match and confirm `matches` is empty.

### Video Controls
1. Hover a video or audio source directly, not only an anchor.
2. Test the configured PiP, loop, and mute shortcuts while the media popup is visible.
3. Confirm the existing play, seek, speed, and native-controls shortcuts still work.

### Modern Media Detection
1. Test media inside an open Shadow DOM component and inside an iframe.
2. Test an image using `srcset`/`picture` and a video using a `<source>` child.
3. Confirm normal page hover behavior remains unchanged when no media is present.

### Settings Backup and Sync
1. Create a local backup, change a harmless preference, then restore the latest backup.
2. Upload preferences to Firefox Sync and download them on the same profile.
3. Confirm local restore includes sieve rules and Sync reports a clear error when unavailable.

### Download Templates and Queue
1. Set a template such as `{site}_{name}_{index}.{extension}`.
2. Save several media items quickly and confirm filenames are sanitized and downloads start in order.
3. Test a URL without a recognizable extension and confirm the MIME fallback still produces an extension.

### Preferences UX
1. Open the preferences page and confirm new installations use the light modern theme.
2. Switch between Light, Dark, High Contrast, and System themes and verify the panel updates immediately.
3. Change interface density and accent color, save, reload, and confirm both persist.
4. Use the settings search and verify unrelated rows are hidden while matching rows remain visible.
5. Change loader preset, size, color, blur, and reduced-motion settings, then test a slow-loading media popup.
6. Change image fit, smoothing, backdrop, and popup radius settings, then verify the popup appearance.
7. Click the extension toolbar icon and confirm the popup provides Preferences, Sieve Editor, Diagnostics, and current-tab toggle actions.

## 0.12.7-dev9 — diagnostic hover eligibility and large-media readiness

See README-DEV.md. New fields: `mediaProfiler.hoverExperiment.observed`, `excluded`, `noShorteningNeeded`, `mediaProfiler.imageBucketTimings`. Compare only same-site, similar-image captures. Original media quality and normal playback should remain unchanged.
