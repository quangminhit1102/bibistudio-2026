# SEO follow-up: product FCP and strict loading certification

## Product mobile: seven interleaved runs before merge

Main `a6df248d65d6e21f933b4a3b0b08fd7bf5bc4a1f`; branch application artifact
`cb5f77d8709a5ab46a27f0174aec189b46a9f169` (same application as tool/report HEAD
`77137a714a73fd9c3255a7e13974f362d4b5951b`). Lighthouse 13.6.0, Chrome
156.0.8078.4, mobile defaults, normal motion, fresh Chrome/cache, ten-second
spacing, alternating source order each round. Local HTTP/1.1, not production.

| Source | FCP samples, ms                          | Median, ms | Performance median |
| ------ | ---------------------------------------- | ---------: | -----------------: |
| Main   | 3385, 3399, 3407, 3422, 3402, 3400, 3405 |  3402.1103 |                 62 |
| Branch | 3411, 3404, 1655, 1656, 3401, 3411, 3417 |  3404.4126 |                 63 |

The original three-run 1657→3390ms median difference **does not hold**. The
same ~1655ms fast mode now appears on the branch. This falsifies a consistent
branch-only 1.7-second SSR regression; it does not prove an exact internal cause
for the model's bimodal output. No product performance fix was made.

Disproof checks against an SSR-delay hypothesis:

- Original fast main run 2: simulated FCP 1657ms, observed trace FCP **376ms**,
  document request TTFB **1.023ms**. Original slow branch run 2: simulated FCP
  3416ms, observed **346ms**, document TTFB **5.085ms**. The measured branch paint
  is earlier, not 1.7 seconds later.
- New main run 3: simulated 3407ms / observed 350ms. New branch run 3: simulated
  1655ms / observed 352ms. Both simulated modes occur without comparable
  measured-paint differences.
- All runs use `configSettings.throttlingMethod=simulate`; Lighthouse's
  `FirstContentfulPaint.computeSimulatedMetric` dispatches to
  `LanternFirstContentfulPaint`. The large gap belongs to the simulated estimate,
  not an observed 1.7-second server stall. **The particular graph/model timing
  condition selecting the fast mode was unverified at this checkpoint.** The
  subsequent offline replay below identifies the model-graph cause.
- Ten isolated local SSR probes: two sequential DB queries per request; summed
  query time 0.93–7.31ms. Response-header latency 2.55–41.62ms (first request cold;
  subsequent maximum 7.53ms). These include local connection/query overhead.
- Main product head 3081 bytes, branch 6216 bytes. Rendering the SSR metadata
  preserves the branch template's body and every non-metadata head element.
  Its preloads/stylesheets are not changed by the SSR renderer itself.

Evidence: `docs/seo-product-followup-before.json`; raw JSON, traces, network logs
and command logs under
`.superpowers/sdd/2026-11-29-seo-performance/task-9-product7-before/` (14/14
successful audits). Local DB/header probes:
`task-9-product-ssr-timings.json`; launcher `run-task8-structure.mjs` in that
workspace. Post-merge reruns are recorded separately below when complete.

## Task 8 Important 4: literal structural gate FAIL

`scripts/seo-structure.mjs` compares served HTML for all ten required routes,
keeps full body bytes, compares ordered head element signatures without removing
hashed resource URLs, hashes all built CSS and JS, audits changed runtime source
outside SEO/handoff/route-head boundaries, and rejects uncommitted app changes
(including NUL-delimited renamed paths). It records its own SHA-256. Unit tests
cover normal SEO-only differences, empty HTML, body/script/style/font/viewport
changes, head-only route normalization and dirty-tree errors.

All ten routes: **body PASS; strict render-head FAIL; overall FAIL**. All nine
built CSS files have identical names and bytes. The SSR renderer alone preserves
the candidate shell, but the candidate build's entry/modulepreload graph differs
from main: besides content-hashed URL changes, `lazyRouteComponent` moves and the
old standalone `seo` and `content-seo` modulepreloads are absent. No preload,
font, image, Maps or other runtime optimization was implemented to disguise this.

This is **not** a loading-frame certification PASS. The earlier sampled pixel
matrix remains a separate result. No threshold or head-equality rule was waived.

Pre-merge source audit also finds main-only login-hardening changes absent from
the branch, affecting ten admin/auth frontend files. They must be restored by
the separately requested normal main merge. Other files outside the requested
SEO/handoff/route-head boundary are the already approved Task 6 inert-parsing
changes in `src/features/admin/content/rich-content.ts` and
`src/lib/content-html.ts`; the type-only `src/platform/site-contract.ts` and
`src/routeTree.gen.ts`; and hosting/robots files `public/.htaccess` and
`public/robots.txt`. They are listed, not silently treated as SEO-only runtime
changes. The route audit excludes only route heads and unused head metadata
bindings, not component/loader code.

Evidence index: `docs/seo-structure-task8.json`; full local evidence
`task-8-structure-before.json`, logs `task-8-structure-{before,unit}.log` in the
workspace. Harness hash is in both indexes. Actual check output:

```text
ℹ tests 6
ℹ pass 6
ℹ fail 0
SEO_STRUCTURE FAIL
```

## Offline replay: model cause of the original FCP jump

The saved traces and network logs reproduce **all six original product FCP
values exactly**, using the installed Lighthouse 13.6.0 Lantern computed metric.
This is an offline replay, not another browser measurement or a website change.

The verified chain is:

1. `configSettings.throttlingMethod=simulate` dispatches FCP through
   `FirstContentfulPaint.computeSimulatedMetric` to Lantern. Replayed values
   exactly match the saved audit values, confirming this path for these inputs.
2. In every original slow case, the first-paint CPU task also contains a
   `FunctionCall` into the cPanel entry script. For example, branch run 2's task
   `958941.601060192455` contains `transitioncancel` at 311.011ms and entry-script
   calls at 311.019/311.042ms, followed by layout and paint. Its graph has a
   direct dependency on `/assets/cpanel-BQV8yWkO.js`.
3. Trace Engine's `PageDependencyGraph.linkCPUNodes` handles `FunctionCall` by
   `addDependencyOnUrl`. FCP's `getRenderBlockingNodeData` always retains the
   first-paint task; the graph clone retains its dependencies even though the
   entry network node is explicitly `renderBlocking: non_blocking`.
4. In that slow graph the entry download finishes at simulated 3360.3513ms,
   followed by the 56ms paint task: **3416.3513ms**. In the fast graph the same
   required paint node has no entry-script callback/dependency, and simulation
   ends at the stylesheet's **1654.95315ms** instead.
5. Counterfactual disproof test: remove **only** the first-paint→entry-script
   model edge, leaving the saved trace, request timings and website untouched.
   The slow branch estimate becomes **1654.42895ms**. The slow main estimate
   similarly becomes **1654.79805ms**. Fast cases have no such edge and remain
   unchanged. A fast branch run uses the exact same `cb5f77d` artifact as the
   original slow branch cases, ruling out a source/build difference as necessary
   for this model fork.

| Saved case                | Original/replayed FCP, ms | Observed FCP, ms | Entry edge | Offline without that edge, ms |
| ------------------------- | ------------------------: | ---------------: | ---------: | ----------------------------: |
| Main original 1           |                 3424.6577 |              363 |          1 |                    1654.79805 |
| Main original 2           |                 1657.1066 |              376 |          0 |                     1657.1066 |
| Main original 3           |                1654.17275 |              358 |          0 |                    1654.17275 |
| Branch original 1         |                 3389.8408 |              350 |          1 |                     1666.8761 |
| Branch original 2         |                 3416.3513 |              346 |          1 |                    1654.42895 |
| Branch original 3         |                 3109.3368 |              315 |          1 |                    1383.82355 |
| Branch seven-run sample 3 |                1654.95315 |              352 |          0 |                    1654.95315 |

This establishes the **model-graph cause of the reported numeric jump**, not a
1.7-second observed SSR/rendering stall. What makes Chrome coalesce those events
into that paint task on a particular run has not been isolated. It happens on
both builds. Do not infer that either absolute simulated mode is ground truth.
The font-loading hypothesis was checked and rejected: seven font requests finish
before observed FCP in both matched slow/fast branch traces; the decisive graph
difference is the entry-script dependency, not a new font/preload from SSR.

Evidence: `docs/seo-product-lantern-cause.json`; workspace
`recompute-product-fcp.mjs` (hash in the index), `task-9-product-lantern-debug.json`
and `.log`. The review archive includes the diagnostic and seven replay inputs.
**Fix commit: none.** No app effect, timer, animation, image or font was altered;
the graph mutation exists only inside the offline diagnostic process.

## Current-main integration and revalidation

Merged `origin/main` `a6df248d65d6e21f933b4a3b0b08fd7bf5bc4a1f` normally as
`e61c45163bfb823d3aaff075e0cd2aa31e0ad65b`; no conflicts, rebase or force-push.
Measured/built branch HEAD: `ac29dd5e62b410b76502b64c844955162265c236`.

New per-run policy (`f7c64fa`) asserts exact perf-research form factor,
throttling, screen emulation and simulated-throttling mode. Before collection,
the benchmark window was fixed at perf-research 2219 mobile / 2221.5 desktop
±25%, with a matched-pair maximum ratio of 1.20. These bounds were implementer
choices, not user-specified tolerances. They were **not widened after results**.
All settings and every benchmark value are retained and indexed.

Full check initially exposed three existing integration issues: formatting in
`scripts/seo-site.mjs`, two old Passenger VM fixtures missing the real SEO helper
and `node:crypto`, and the CI policy test incorrectly treating the explicitly
manual parity suite as automatic. Corrected in separate `d8d95f1`/`ac29dd5`
commits. Existing readiness/auth assertions remain; CI configuration is unchanged.

Final `npm run check` exits 0; actual output:

```text
Test Files  143 passed (143)
      Tests  544 passed (544)
 Test Files  141 passed (141)
      Tests  535 passed (535)
ℹ tests 605
ℹ pass 605
ℹ fail 0
```

All automatic browser suites also passed; the SEO browser suite ends:

```text
SANITIZER_RICH_POST_CAPTIONS: 2
SANITIZER_UNSUPPORTED_REQUESTS: []
SEO_BROWSER_BASELINE_EXCEPTIONS: 1
ℹ tests 2
ℹ pass 2
ℹ fail 0
```

`node scripts/build.mjs` exited 0, packaged `local-ac29dd5...`, schema version 8,
identity migration range 5–5. Logs: `task-9-main-merge-check-final.log` and
`task-9-main-merge-build.log` in the workspace.

### Sampled parity PASS; strict loading certification still FAIL

Fresh main→main and main→branch: **20 cases / 180 frame pairs each**, zero gated
pixels, zero blockers. Existing exact Maps and counted baseline exceptions
remain the only allowances. Actual registered suite output:

```text
✔ PR 1 exact public loading and motion parity against pinned main; no tolerance or effect disabling (973459.523365ms)
ℹ tests 1
ℹ pass 1
ℹ fail 0
```

| Page         | Desktop sampled | Mobile sampled | Literal loading structure |
| ------------ | --------------- | -------------- | ------------------------- |
| Home         | PASS            | PASS           | FAIL                      |
| Products     | PASS            | PASS           | FAIL                      |
| Product type | PASS            | PASS           | FAIL                      |
| Product      | PASS            | PASS           | FAIL                      |
| Collections  | PASS            | PASS           | FAIL                      |
| Collection   | PASS            | PASS           | FAIL                      |
| Blog         | PASS            | PASS           | FAIL                      |
| Article      | PASS            | PASS           | FAIL                      |
| About        | PASS            | PASS           | FAIL                      |
| Contact      | PASS            | PASS           | FAIL                      |

All ten served bodies remain byte-identical, all nine CSS files remain identical,
and SSR preserves the candidate template's render-affecting head exactly.
However main→branch entry/modulepreload hashes, membership and order differ, so
the literal gate fails. Main-only login-hardening differences are now gone.
Outside-boundary runtime changes are only the already approved Task 6 changes
in `rich-content.ts` and `content-html.ts`; `site-contract.ts` is type-only and
the two public hosting/robots files are not client JS. The conservative route
audit flags three index routes because property-name identifiers confuse unused
binding counts. A separate exact comparison confirms those flags are **only**
removal of the old head-only title/description declarations; component/loader
code matches. They are recorded, not used to waive the head gate.

Latest manifests: `task-8-merged-matrix/populated/{control,candidate}/manifest.json`;
screenshots/videos are referenced there. The committed index now distinguishes
sampled PASS from loading-structure FAIL. Human animation approval, exhaustive
loading/FOUC and warm-cache certification remain unclaimed.

### Lighthouse: 128 collected; benchmark validation INCOMPLETE

The ≥2-point rule was interpreted across **any** reported category, including
agentic-browsing, so all 20 cells were rerun: three runs/source/cell, except seven
interleaved product-mobile runs/source. All 128 reports exist; no transport or
Lighthouse runtime failures, but **eight benchmark guard rejections across eight
cells**. Only **12/20 cells** have complete validated sets. Every run passed
the exact configSettings checks; benchmark indices range 1545–2190.5, median
1896.5 main / 1935 branch. The physical cause of that host drift is not established.

Examples of the actual rejection output:

```text
Settings validation: benchmarkIndex outside perf-research reference ±25%: 1545
Settings validation: Paired benchmarkIndex differs by >20%: 1.2156573116691285
TARGET_UNMET
Exit code: 1
```

The eight affected cells are home desktop, product mobile/desktop, collections
mobile, collection desktop, article mobile, and contact mobile/desktop. No
selective resampling or post-hoc bound relaxation was performed.

| Seven-run FCP medians   |       Main |     Branch | Qualification                                                                        |
| ----------------------- | ---------: | ---------: | ------------------------------------------------------------------------------------ |
| Before main merge       | 3.4021103s | 3.4044126s | Original capture predates guard; later audit rejects pair 4 (1658 vs 2015 benchmark) |
| After main merge        | 3.4058764s | 1.6555373s | Unfiltered seven runs; main run 5 benchmark 1545 rejected                            |
| After a performance fix |        N/A |        N/A | No performance fix made                                                              |

The apparent FCP regression does not reproduce consistently and even reverses,
but **neither seven-run set satisfies the later benchmark-quality rule fully**.
The offline exact replay establishes the model mechanism independently; these
raw medians must not be advertised as a validated speedup or non-regression.

Below are **unfiltered** main→branch medians /100, not the collector's partial
medians after excluding rejected runs. `*` means the cell is benchmark-invalid.

| Path                                        | Device    | Performance | Accessibility | Best Practices |     SEO | Agentic |
| ------------------------------------------- | --------- | ----------: | ------------: | -------------: | ------: | ------: |
| /                                           | mobile    |       61→63 |         96→96 |          96→96 | 100→100 |  50→100 |
| /                                           | desktop * |       82→82 |         96→96 |          96→96 | 100→100 |  50→100 |
| /products                                   | mobile    |       64→66 |         98→98 |        100→100 | 100→100 |  50→100 |
| /products                                   | desktop   |       99→99 |         98→98 |        100→100 | 100→100 |  50→100 |
| /products/notebooks                         | mobile    |       66→65 |         98→98 |        100→100 | 100→100 |  50→100 |
| /products/notebooks                         | desktop   |       85→87 |         98→98 |        100→100 | 100→100 |  50→100 |
| /products/bun-bo-hue-notebook               | mobile *  |       62→67 |         96→96 |        100→100 | 100→100 |  50→100 |
| /products/bun-bo-hue-notebook               | desktop * |       86→86 |         96→96 |        100→100 | 100→100 |  50→100 |
| /collections                                | mobile *  |       66→66 |         96→96 |        100→100 | 100→100 |  50→100 |
| /collections                                | desktop   |       89→90 |         96→96 |        100→100 | 100→100 |  50→100 |
| /collections/explore-vietnam                | mobile    |       66→63 |         96→96 |        100→100 | 100→100 |  50→100 |
| /collections/explore-vietnam                | desktop * |       88→87 |         96→96 |        100→100 | 100→100 |  50→100 |
| /blog                                       | mobile    |       72→66 |         96→96 |        100→100 | 100→100 |  50→100 |
| /blog                                       | desktop   |       87→88 |         96→96 |        100→100 | 100→100 |  50→100 |
| /blog/5-thoi-quen-viet-tay-de-song-cham-hon | mobile *  |       69→67 |         96→96 |         77→100 | 100→100 |  50→100 |
| /blog/5-thoi-quen-viet-tay-de-song-cham-hon | desktop   |       94→95 |         96→96 |         77→100 | 100→100 |  50→100 |
| /about                                      | mobile    |       72→71 |       100→100 |        100→100 | 100→100 |  50→100 |
| /about                                      | desktop   |       90→90 |       100→100 |        100→100 | 100→100 |  50→100 |
| /contact                                    | mobile *  |       72→72 |         96→96 |        100→100 | 100→100 |  50→100 |
| /contact                                    | desktop * |       96→96 |         96→96 |        100→100 | 100→100 |  50→100 |

Raw package `task-9-lighthouse-merged/` retains every report, trace, network log,
command, validation error and hash. Index: `docs/seo-followup-merged.json`. Scanned
all 128 network logs: **zero requests to bibistudio.vn**. No production, cPanel,
SSH, deploy or workflow dispatch occurred. All four PR 2 candidates remain untouched.

## Remaining acceptance work at 1a739e1 (before the subsequent ruling)

1. Loading structure: decide how changed content-hashed entry URLs and the changed
   metadata modulepreload graph can satisfy the literal rule. No normalization
   or application/build behavior change was silently approved.
2. Performance quality: use a stable/isolated execution slot, then rerun the eight
   benchmark-invalid cells as complete paired three/seven-run sets under the
   existing bounds. Do not treat this collection as a fully validated comparison.

## Subsequent controller ruling: pre-JS loading certification

The controller replaced literal hashed-JS head identity with a pre-JS gate:
identical body bytes, stylesheet links and order, built CSS bytes, inline styles,
font links and non-JS preloads, viewport/theme-color; all executable scripts must
be module or effective async/defer, with no new render-blocking element. JS
chunk differences are reported by Vite manifest source name, not rejected solely
for changed hashes/order. Unexplained or non-SEO/non-Task-6 membership changes
still fail. Reason: the certification concerns the pre-JS shell, while hashed JS
filenames change on code changes. This does not certify arbitrary JS-executed
loading behavior or replace sampled parity/source review.

The primary benchmark result is capped at three paired attempts per invalid
cell. The collector incorrectly allowed three rounds of three pairs; five
extra pairs were collected and are quarantined, never used to establish primary
validity. Four cells remain invalid within the requested cap. Neither half of a
rejected pair is reused. Benchmark bounds/configuration remain unchanged. No
further collection was run after this correction. All observations are retained.

Latest ruled structure and final validated-table results are recorded in
`2026-11-29-seo-loading-ruling.md` and the updated compact evidence indexes.
