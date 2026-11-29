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
  animation fast-forwarding. There are no masks or pixel tolerances.
- The full same-main control must have zero differing decoded RGBA pixels and
  no capture/resource blockers on every frame before the branch run starts.
- Browser errors are retained separately from pixel results. The known home
  duplicate-name/aborted-transition pair is matched precisely by role and type.
  Snapshot-capture errors are baseline only if the same page/device main control
  reproduced them on both sides. Other errors remain unapproved.

Zero still pixels do not constitute human animation approval. Specific effects
that cannot be sampled deterministically must retain their nonzero counts, be
labelled **needs video review**, and have side-by-side recordings for Minh. They
must not be turned into numeric passes by tolerances or hidden regions.

The Maps tile/canvas presentation can differ even between two copies of main.
The capture records full-frame difference bounds and identical iframe URL/box
identities to identify this particular review item, but does not mask the iframe
or subtract its pixels. `NEEDS_VIDEO_REVIEW` is explicitly nonzero. Such a
control blocks the strict branch gate; only Minh can decide what to do with its
side-by-side video. The harness never silently treats a deferred frame as zero.

`pairEvidenceVideos(videos, output)` uses local ffmpeg to put the baseline on
the left and the candidate on the right. Native recording PTS is retained with
equal playback starts and no speed changes. These are recordings of the stepped
sampling protocol, not proof of live-network or normal-wall-clock performance.
The CLI returns exit 2 for evidence still requiring video review, even if its
sampled pixels are all zero; exit 1 means capture/resource/pixel blockers.

## Evidence storage

Native PNGs, raw video pairs, resource blobs and detailed manifests stay outside
git in the persistent SDD workspace. The task report records exact paths,
checksums, source pins, per-page/device verdicts and any manual-review items.
Do not publish raw vendor headers or private test configuration in git.
