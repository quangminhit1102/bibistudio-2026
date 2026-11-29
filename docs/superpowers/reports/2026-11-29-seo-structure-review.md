# Task 8 structure re-review — fix round 1

Main `a6df248d65d6e21f933b4a3b0b08fd7bf5bc4a1f`; existing candidate application
`ac29dd5e62b410b76502b64c844955162265c236`; integration input
`a39000db65f91982f51aef2c0e2191c531689b56`. No application/UI/effect edit or
new browser/Lighthouse collection. Minh still needs to review the controller's
pre-JS ruling; this closes implementation holes, not that approval decision.

## Changes

- `scripts/seo-structure.mjs`: compare bytes before head, between head/body and
  after body through EOF, plus literal head boundary tags. The common
  compareHtml implementation gates both main-vs-candidate and
  candidateShellPreserved, so a trailing stylesheet cannot escape either check.
- The canonical exemption requires rel exactly `canonical`. SEO meta requires
  exact name/property tokens and no http-equiv; mixed canonical/stylesheet or
  preload links and disguised refresh/CSP meta are not waived.
- Actual main.tsx source diff audited: one removeServerSeoTags import plus one
  call with document immediately before createRoot. AST comparison preserves
  every other entry statement/import and fails on missing/extra/moved calls,
  wrong argument or unrelated app changes. The real artifact pair passes.
- `scripts/check.mjs` already discovered all .test.mjs dynamically. Explicitly
  seed/deduplicate seo-structure.test.mjs so removal cannot silently omit it.
- `scripts/seo-structure.test.mjs`: exterior/late stylesheet, exact metadata and
  entry-source negative/normal/empty cases. Dirty app/source/media/chunk gates
  remain strict. No other application source boundary was broadened.

## Verification

Workspace W: `/home/ubuntu/repos/wt-seo-audit/.superpowers/sdd/2026-11-29-seo-performance/`.
RED: new main audit export absent, test module failed before implementation.
`node --test scripts/seo-structure.test.mjs` (W/task-8-structure-fix-unit.log):

```text
ℹ tests 12
ℹ pass 12
ℹ fail 0
```

Existing-artifact loopback rerun: W/run-task8-ruled.mjs;
W/task-8-structure-fix-cli.log and W/task-8-structure-ruled.json. The committed
[compact index](../../seo-structure-task8.json) includes exterior hashes and
mainSourceAudit; [parity index](../../seo-parity-task-8.json) pins this harness.

| Route                                       | Structure | Exterior identical | Candidate shell preserved |
| ------------------------------------------- | --------- | ------------------ | ------------------------- |
| /                                           | PASS      | true               | true                      |
| /products                                   | PASS      | true               | true                      |
| /products/notebooks                         | PASS      | true               | true                      |
| /products/bun-bo-hue-notebook               | PASS      | true               | true                      |
| /collections                                | PASS      | true               | true                      |
| /collections/explore-vietnam                | PASS      | true               | true                      |
| /blog                                       | PASS      | true               | true                      |
| /blog/5-thoi-quen-viet-tay-de-song-cham-hon | PASS      | true               | true                      |
| /about                                      | PASS      | true               | true                      |
| /contact                                    | PASS      | true               | true                      |

```text
SEO_STRUCTURE PASS
```

All nine CSS files identical; scripts nonblocking; no unexplained chunk source.
Every route retains entry cpanel.html and removes only explained modulepreloads
seo/content-seo. Main-source non-handoff runtime identical and position valid.
New harness SHA256:
`0a1d5479f828ce8e3771f12bb301d25049e01a3c68bc7c1a9642980cd6f59417`.
Scoped ESLint and Prettier completed without errors. The original sampled pixel
matrix is not rerun because application/artifact inputs did not change.

The only on-disk Task 8 review message was the older parity review; its remaining
loading/quantization/long-page limitations stay deferred as already ledgered.
The latest structure findings supplied in the handoff are all addressed above.
This is not live hosting or human animation certification. Host gate remains OPEN.
