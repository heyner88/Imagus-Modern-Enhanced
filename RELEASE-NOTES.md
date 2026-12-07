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
