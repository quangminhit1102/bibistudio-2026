# PR 1 deterministic public-page evidence

This is a manual artifact-to-artifact gate, not a production test. It never
fetches a production origin. Default CI/browser checks do not run it: the two
locally built releases and the retained offline resource archive are explicit
prerequisites. Missing inputs fail; there is no silent skip.

## Run

Use Node 24 and the guarded local MariaDB test environment documented in
`build-and-deploy.md`. Both artifacts must be built from the named source SHAs;
do not substitute a downloaded production build for a source baseline.

```sh
export BIBI_SEO_BASELINE_ARTIFACT=/absolute/path/to/main-release
export BIBI_SEO_CANDIDATE_ARTIFACT=/absolute/path/to/branch-release
export BIBI_SEO_RESOURCE_MANIFEST=/absolute/path/to/offline/manifest.json
export BIBI_SEO_PARITY_OUTPUT=/absolute/path/to/new-evidence-directory
node scripts/check.mjs e2e seo-parity
```

The resource manifest names SHA-256 blobs in its sibling `resources/` directory.
Only the archived bytes are read; missing records or hash mismatches block the
gate. No request falls back to a live vendor. Local image requests on both
builds receive the same baseline-artifact fixture bytes. Vendor RPC responses
are pinned by endpoint to one recorded response, removing session/nonce-dependent
vendor data; this is a controlled vendor fixture, not live Maps certification.
Cache is explicitly disabled on both sides. Record the archive hash alongside
the source, browser, installed-font and asset hashes.

The default matrix is populated/cold: ten public page types, desktop 1440×1000
and mobile 390×844. `BIBI_SEO_PARITY_DATASETS=populated,empty` adds an empty fixture;
warm-cache certification is not claimed while cache is disabled.
`BIBI_SEO_PARITY_ROUTES='["/"]'` selects a diagnostic subset, never a full matrix.
`BIBI_SEO_PARITY_CONTROL=main` runs only the same-main control.

## Sampling protocol

- Each document gets `page.clock.install()` at the same fixed start, paused
  before navigation. Timers and rAF advance through `clock.runFor` in 50-ms steps.
- CDP Animation playback is zero. Every CSS/Web Animation is paused and sought
  to elapsed virtual time since that animation was first observed. Finite
  animations finish at their specified end, preserving completion callbacks.
- Images, fonts and API work settle without advancing virtual time. “Initial”
  means app/resources-ready at virtual time zero, not a live-network first paint.
- Both pages receive identical absolute scroll coordinates, pointer coordinates,
  keyboard inputs and elapsed-time steps. SPA destination and back URL are checked.
- Screenshots allow animations rather than invoking Playwright's screenshot
  animation fast-forwarding. Raw PNGs and full-frame difference counts remain
  unmodified. No pixel tolerance is used.
- The full same-main control must have zero differing decoded RGBA pixels outside
  the sole authorized Maps exclusion, and no capture/resource/error blockers on
  every frame before the branch run starts.
- Browser errors are retained separately from pixel results. The known home
  duplicate-name/aborted-transition pair is matched precisely by role and type.
  Snapshot-capture errors are baseline only if the same page/device main control
  reproduced them on both sides. The article's exact unknown-scheme console error
  is allowed only with a `bibi-media:` resource URL and only on main (both copies
  for a main→main control). All real branch browser errors fail, including any
  branch unknown-scheme request, except the three exact home view-transition
  messages when their individual counts match both main control roles exactly.
  The main side of a comparison must also match the control's counts. Other
  main errors remain unapproved.

Zero still pixels do not constitute human animation approval. Specific effects
that cannot be sampled deterministically must retain their nonzero counts, be
labelled **needs video review**, and have side-by-side recordings for Minh. They
must not be turned into numeric passes by tolerances or hidden regions.

Minh authorized exactly one gate exclusion: pixels inside a cross-origin Google
Maps iframe. Every frame asserts identical iframe src, exact (unrounded) position,
size and content-box geometry on both sides, including when its pixels happen to
match. Missing/moved/resized/changed-src Maps frames fail rather than broadening
the exclusion. Pixel centers must be strictly inside the content box to qualify;
borders and pixels whose centers lie outside or on the boundary stay in the zero gate. Non-Google
hosts and same-origin iframes are not eligible. Raw whole-frame metrics remain
alongside `gatedDifferingPixels`, `gatedMaxChannelDelta`, `excludedPixels` and
`assertedMaps`. Reason: third-party rendering PR 1 does not control or change.
Cost if wrong: a change inside the map box goes unseen. Every other pixel stays
at zero tolerance. The prior main→main control counts as passed under this ruling;
the current run additionally captures fresh exact-geometry controls.

`pairEvidenceVideos(videos, output)` uses local ffmpeg to put the baseline on
the left and the candidate on the right. Native recording PTS is retained with
equal playback starts and no speed changes. These are recordings of the stepped
sampling protocol, not proof of live-network or normal-wall-clock performance.
The CLI returns exit 0 for a complete accepted automated branch matrix; exit 1
means capture/resource/pixel/error blockers. This is not human video approval.
It requires `--main-sha` and `--branch-sha` source pins. The registered E2E gate
pins main and uses the actual checked-out branch HEAD, rejects control-only and
route-subset overrides, and requires all ten routes on both devices. Candidate
images come from the candidate server, not main. All build image/font hashes
must match and every requested image is byte-compared between both origins.
Only changed Map pixels passing hit tests on both sides may be excluded; pointer-
events eligibility is restored synchronously after the probe, with no screenshot
or event-loop turn while overridden. Focus decoration disables the exclusion.
The exact Maps SLO timing collector POST/OPTIONS has an explicitly synthetic
local CORS 204 fixture, recorded in the manifest; it was absent from the archive.
This is not a claim of vendor telemetry acceptance. Rendering endpoints still
require archived bytes and all other unknown requests block the run.

Deferred review coverage: the first sample remains after load and fonts; this
does not certify first-paint/FOUC or every intermediate loading frame. Animation
start times are still quantized to 50ms and long pages have three scroll samples.
These limitations are not evidence of full loading-waterfall or effect-timing
parity and do not authorize new delivery optimizations without further evidence.

## Evidence storage

Native PNGs, raw video pairs, resource blobs and detailed manifests stay outside
git in the persistent SDD workspace. The task report records exact paths,
checksums, source pins, per-page/device verdicts and any manual-review items.
Do not publish raw vendor headers or private test configuration in git.

## Task 8 populated/cold result

Pinned locally built sources: main `a6df248d65d6e21f933b4a3b0b08fd7bf5bc4a1f`,
branch HEAD under test `bb92ada8e99c379f143dbbdfbaa53f372cebd59d`.
The fresh main→main control passes: 20 cases / 180 pairs, zero gated differences.
The complete main→branch capture also has zero gated differences in all 180
pairs and passes the count-matched error gate: **Task 8 PASS for this sampled
protocol**, with the deferred coverage above. Control retains six raw differing
pairs and branch retains three, entirely in authorized Map pixels. No capture/
resource blockers. All 109 image/font hashes and all CSS assets match. No
production UI or effects were changed.

| Page type         | Desktop | Mobile |
| ----------------- | ------- | ------ |
| Home              | PASS    | PASS   |
| Products          | PASS    | PASS   |
| Product type      | PASS    | PASS   |
| Product detail    | PASS    | PASS   |
| Collections       | PASS    | PASS   |
| Collection detail | PASS    | PASS   |
| Blog              | PASS    | PASS   |
| Article           | PASS    | PASS   |
| About             | PASS    | PASS   |
| Contact           | PASS    | PASS   |

The branch article has **zero** unknown-scheme errors. Twelve main-only article
`bibi-media:` errors are allowed in the branch comparison (24 in the two-copy
main control), with the actual console resource URLs retained as proof.

Home emits six branch errors per device: three duplicate-name console messages,
two aborted-start errors and one snapshot-capture error. All three exact messages
also reproduce on both main control roles:

```text
Unexpected duplicate view-transition-name: product-sai-gon-map-notebook
Transition was aborted because of invalid state. Animation start failed
Transition was aborted because of invalid state. Snapshot capture failed
```

The controller explicitly approved these errors on the branch only when their
per-message counts match both main control roles exactly. The comparison's main
role must also match those counts. Every other branch error still fails. No
effect was modified to suppress errors. Human animation approval is not claimed.

Evidence index and checksums: [seo-parity-task-8.json](seo-parity-task-8.json).
Raw evidence lives under the persistent SDD workspace at
`task-8-review-matrix-v3/populated/`: `control/manifest.json`,
`candidate/manifest.json`, `candidate/review.html` and
`candidate/side-by-side-manifest.json` (20 paired videos). The full run log is
`task-8-review-matrix-v3.log` in the workspace. Empty/warm was not run:
the full cold run took about 15 minutes and this protocol explicitly disables
cache; no warm-cache certification is implied.

Checks: comparator/policy and stage-selection tests passed (`21` tests, `0`
failures); scoped ESLint passed. The registered suite was invoked directly with
`node --test tests/e2e/seo-parity.spec.mjs` using the rebuilt artifacts; both full
matrices and the final assertion pass (`1` test, `0` failures).
