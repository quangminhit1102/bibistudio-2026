# Hero baseline — Task 1 evidence and qualifications

Task 1 evidence is captured under the owner's revised instruction to finish independently of the VI comparison. The retained PR #30 gate MATCHes; the fresh official capture and the once-aligned hero capture both accept **31/31 strict triples**. Newly packaged `721a6ec` remains **NEEDS_APPROVAL for transport**, not a full green producer-bound gate. Three mobile and three desktop home Lighthouse runs are complete, with CPU-calibration qualifications below. No frozen fixture, comparator, transport declaration or public UI was edited. Earlier failed runs and stop decisions are retained as history, not discarded.

## Inputs and retained artifacts

- Clean detached producer: `721a6ec430e803eb6bdb84066440d3840191599e`.
- Producer source: `/home/ubuntu/repos/hero-slider-evidence/baseline/source`.
- Producer package: `/home/ubuntu/repos/hero-slider-evidence/baseline/package/local-721a6ec430e803eb6bdb84066440d3840191599e`.
- Package archive SHA-256: `1401d7665b78e2c1a8a596f4647cb01c6f3c9a11c26de4c2dc057d562910bc15`.
- Clock: `2026-11-29T12:00:00.000Z`.
- Chrome: `Google Chrome for Testing 156.0.8078.4` (the pinned Playwright executable, not the PATH desktop browser).
- Raw input/package/font/seed/media/config/comparator receipt: `/home/ubuntu/repos/hero-slider-evidence/baseline/receipt.json`.
- Fixture receipt: `/home/ubuntu/repos/hero-slider-evidence/baseline/fixture.json`.
- Complete 31-state capture: `/home/ubuntu/repos/hero-slider-evidence/baseline/vi-capture/manifest.json`.
- Capture/build log: `/home/ubuntu/repos/hero-slider-evidence/task-1-capture.log`.

The frozen and candidate capture environment objects match exactly, including seed fixture identity, 804-file media identity, Chrome binary hash and system-font hash. Source/package SHA checks and archived font hash checks passed before capture. The source worktree remained clean after packaging. This does not constitute a passing VI gate.

## RED/GREEN unit evidence

Command: `node --test scripts/hero-evidence.test.mjs`.

Before implementation:

```text
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/home/ubuntu/repos/hero-slider/scripts/hero-evidence.mjs'
ℹ tests 1
ℹ pass 0
ℹ fail 1
```

After implementation:

```text
ℹ tests 24
ℹ pass 24
ℹ fail 0
ℹ skipped 0
```

The helper successfully served the packaged producer and disposed its isolated loopback test schema/server. The Lighthouse execution path has not yet run and remains unverified.

## Actual capture failure

```text
AssertionError [ERR_ASSERTION]: Unapproved selector/geometry/pixel delta
    at caseVariant (.../tests/fixtures/i18n-translations/delta.mjs:50:10)
    at compareCaptures (.../scripts/i18n-visual.mjs:548:25)
HERO_CAPTURE_EXIT=1
```

Read-only diagnostic checks of the retained bytes found 30 accepted strict triples (28 original, two previously approved selector variants). The sole unapproved triple is:

`/products/bun-bo-hue-notebook:mobile:gallery-next`.

Its DOM and PNG bytes are identical to the frozen original, with zero changed pixels. Only three geometry values differ, in the two underlying mobile gallery pagination spans:

| Geometry coordinate | Frozen | Candidate |
| --- | ---: | ---: |
| First span width (`geometry[92][3]`) | 7.109375 | 6.625 |
| Second span x (`geometry[93][1]`) | 202.109375 | 201.625 |
| Second span width (`geometry[93][3]`) | 22.875 | 23.359375 |

The matching DOM identifies these as `transition-all duration-500` spans, with target widths `w-1.5` and `w-6`. Both captures contain intermediate widths, not the CSS endpoints. The existing gallery-next capture presses ArrowRight, advances the virtual clock by 400ms and then calls the existing settling/snapshot code (`scripts/i18n-visual.mjs:1058–1060`, `850–852`, `653–660`). This establishes the reachable animated surface involved. The owner subsequently classified this as a known capture-timing flake, citing the same producer's previous MATCH and the identical DOM/PNG. The precise scheduling sequence has not been traced. The matching screenshot disproves a visible pixel regression in this particular state but does not waive strict geometry identity.

Candidate screenshot: `/home/ubuntu/repos/hero-slider-evidence/baseline/vi-capture/03-mobile-gallery-next.png`.

## Authorized unchanged retries — exhausted

Each retry used the original CLI and pinned flags unchanged, with only a fresh output directory to preserve all earlier evidence. No retries are automatic or built into the runner. Clean detached source, harness/helper hashes, comparator hash, seed/font/Chrome/control identities and capture environment identities were checked against the initial run. All remained identical. Application/package file bytes also remained identical except for `frontend/.vite/manifest.json`: it records the absolute CSS source path under each fresh worktree directory. Direct JSON equality fails on that metadata path, not just serialization; replacing only the known per-worktree source prefix in this read-only diagnostic makes all three manifests structurally identical. No stored artifact or comparison input was rewritten. All emitted/served assets retain identical bytes.

| Authorized retry | Output directory under `/home/ubuntu/repos/hero-slider-evidence/` | Strict triples | Exit |
| --- | --- | --- | ---: |
| 1 | `baseline-retry-1` | 30/31; only mobile gallery-next fails | 1 |
| 2 | `baseline-retry-2` | 30/31; only mobile gallery-next fails | 1 |
| 3 | `baseline-retry-3` | 30/31; only mobile gallery-next fails | 1 |

Each retry captured identical DOM/PNG bytes to the frozen original for the failing state. All three retries produced the same three geometry values (distinct from the first, pre-authorization failed run retained above):

| Geometry coordinate | Frozen | Each of retries 1, 2 and 3 |
| --- | ---: | ---: |
| First span width (`geometry[92][3]`) | 7.109375 | 7.421875 |
| Second span x (`geometry[93][1]`) | 202.109375 | 202.421875 |
| Second span width (`geometry[93][3]`) | 22.875 | 22.5625 |

All three logs end with:

```text
AssertionError [ERR_ASSERTION]: Unapproved selector/geometry/pixel delta
    at caseVariant (file:///home/ubuntu/repos/hero-slider/tests/fixtures/i18n-translations/delta.mjs:50:10)
    at compareCaptures (file:///home/ubuntu/repos/hero-slider/scripts/i18n-visual.mjs:548:25)
    at async compareVi (file:///home/ubuntu/repos/hero-slider/scripts/hero-evidence.mjs:168:18)
    at async main (file:///home/ubuntu/repos/hero-slider/scripts/hero-evidence.mjs:422:16)
```

Shell results:

```text
HERO_RETRY_1_EXIT=1
HERO_RETRY_2_EXIT=1
HERO_RETRY_3_EXIT=1
```

Retained logs: `task-1-retry-1.log`, `task-1-retry-2.log`, `task-1-retry-3.log` under `/home/ubuntu/repos/hero-slider-evidence/`. Each retry directory contains its own full 31-state capture, package/source, fixture and receipt. Machine-readable diagnostic results, including all changed coordinates and input/harness identity checks: `/home/ubuntu/repos/hero-slider-evidence/retry-diagnostics.json`.

## Historical stop after the authorized retries

Mobile/desktop Lighthouse, LCP and performance scores: **not captured**. The runner stops before Lighthouse on the geometry failure, as required by Task 1. `HERO_BASELINE_CAPTURED` was not emitted. No transport-only approval assertion can supersede this failure.

The owner's three-retry stop condition was obeyed at that point, with local/remote HEAD still `69dabab4413a9dbcfe36b1acdeb60cb3629765ef`. The following new decision superseded that stop: diagnose the official gate at `721a6ec`, align the hero procedure if it passes, capture home performance independently either way, commit/push Task 1, then implement Task 2. No permission to edit fixtures/comparators/transport approval was granted or inferred.

## Official diagnosis and one aligned recapture

From the clean `/home/ubuntu/repos/wt-i18n-content` worktree at `721a6ec`, ran the documented CLI against the exact previously approved producer capture, original identity maps, independent error control and unchanged ledger:

```sh
node scripts/i18n-visual.mjs compare \
  --baseline /home/ubuntu/repos/seo-audit-artifacts/i18n/pr3/final/strict-vi/fresh-pinned \
  --candidate /home/ubuntu/repos/i18n-content/task-11/pr30-review/vi-candidate \
  --out /home/ubuntu/repos/hero-slider-evidence/official-retained-comparison \
  --replacements /home/ubuntu/repos/i18n-content/task-11/pr30-review/baseline-identities.json \
  --candidate-replacements /home/ubuntu/repos/i18n-content/task-11/pr30-review/candidate-identities.json \
  --baseline-errors /home/ubuntu/repos/seo-audit-artifacts/i18n/pr3/final/strict-vi/fresh-control \
  --approved-pr3 true --pr3-publication published \
  --transport-declaration docs/i18n-transport-assets.json
```

```text
I18N_COMPARISON MATCH {"cases":31,"changedPixels":3641}
OFFICIAL_RETAINED_GATE_EXIT=0
```

Important provenance distinction: the approved capture's producer is **eb91427**, not approval commit **721a6ec**. Re-running that comparison cannot test fresh browser sampling. Therefore also served a fresh `721a6ec` package using the old PR #30 server procedure and invoked the unchanged documented `fixture`, `capture` and `compare` CLIs from the clean worktree. All 31 strict triples passed, including mobile gallery-next; only head/clientHead transport changes remained (`I18N_COMPARISON DIFFERENT`, exit 1, 3641 already-approved selector pixels). Raw evidence: `official-fresh/`, `official-fresh-comparison/`, `official-fixture.json`, `official-*-identities.json`, and `official-fresh.log` under `/home/ubuntu/repos/hero-slider-evidence/`. The operational reproduction script is `official-fresh.mjs` there; the reusable committed helper implements the server behavior.

Procedure comparison:

- Capture waits/stabilization: identical calls to the original `capture()` implementation; same virtual clock, `settle`, `settleMotion`, 400ms gallery steps and screenshot settings. No extra waits, animation suppression, geometry normalization or retry loop added.
- Browser: same Playwright Chromium, headless launch, vi-VN locale, viewports, original archived fonts and empty fresh contexts.
- Server: the hero helper had added an outer x-powered-by override and method/file-extension rejection plus a narrower sitemap exclusion. Removed those differences to use the official Express static-then-SEO routing unchanged.
- Backend: hashes of every non-source-map compiled backend file matched between the official worktree and packaged producer. The hero helper continues loading the exact packaged backend, rather than substituting candidate source. Both procedures use isolated loopback databases, identity/content migration, original content seed and the same fixed timestamps. The helper additionally verifies package dependency locks and isolates random auth passwords; no public rendering is changed.

Ran the aligned hero baseline **once**, in `baseline-official-aligned/`. Its immutable comparison accepted all 31 strict triples and semantic heads, with no unapproved geometry/pixel/DOM difference. `vi-result.json` records:

```text
"status": "NEEDS_APPROVAL"
"comparisonStatus": "DIFFERENT"
"cases": 31
"changedPixels": 3641
"ledgerError": "Transport producer source differs ..."
```

All remaining differences are `head`/`clientHead` transport nodes. No transport approval was written. The routing alignment followed by a passing strict capture does **not** prove those routing guards caused the original timing flake; no guard-specific request/counterfactual established that link. Fresh official sampling passing also does not support a settled diagnosis of environment drift. The exact scheduling cause remains unverified.

Aligned package archive SHA-256: `1f484b2058d231b0dc8ca08387d19d635677a099641ea7ed879afde74eccbe47`. Its full receipt is `baseline-official-aligned/receipt.json` under the persistent evidence root.

## Home performance baseline — independent of VI comparison

The first Lighthouse run after the aligned capture retained a valid raw report but stopped on the existing historical perf-research benchmark bound (benchmarkIndex 1595, below 2219 × 0.75). This is not a bad throttle setting and is not a VI failure. That raw attempt remains in `baseline-official-aligned/lighthouse/`; it is **not** one of the six runs summarized below.

Added the explicit independent mode, validating retained source/package/input hashes before serving that same packaged artifact:

```sh
node scripts/hero-evidence.mjs performance \
  --candidate /home/ubuntu/repos/hero-slider-evidence/baseline-official-aligned \
  --out /home/ubuntu/repos/hero-slider-evidence/home-performance
```

```text
HOME_PERFORMANCE_EXIT=0
```

This mode does not run, waive or label the VI gate green. The original combined baseline command did not emit `HERO_BASELINE_CAPTURED`; the independent performance collection completed instead, per the revised owner instruction.

Lighthouse **13.6.0**, Chrome **156.0.8078.4**, normal motion, one fresh cold browser per run, archived external fonts only. Mobile: simulated 4× CPU, 150ms RTT/1638.4Kbps; desktop preset: simulated 1× CPU, 40ms RTT/10240Kbps. Raw settings and all category scores are retained.

| Device | Runs | Median LCP | LCP range | Median performance | Performance range |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mobile | 3 | 14972.691ms | 14038.007–14992.399ms | 59/100 | 57–61/100 |
| Desktop | 3 | 2911.835ms | 2907.098–2954.357ms | 83/100 | 82–83/100 |

| Device | Median FCP | Median CLS | Median TBT | Median speed index |
| --- | ---: | ---: | ---: | ---: |
| Mobile | 2672.283ms | 0 | 485ms | 4315.114ms |
| Desktop | 433.248ms | 0.02178785 | 23ms | 1381.818ms |

Other median category scores on both devices: accessibility 0.96, best-practices 0.96, SEO 1, agentic-browsing 1.

**CPU comparability qualification:** benchmarkIndex values were mobile **1837, 2002, 1105** and desktop **1267.5, 1298, 1830**. Mobile run 3 and desktop runs 1–2 are outside the historical perf-research ±25% reference. The runner records these as `CALIBRATION_DRIFT`, not MATCH. The old all-route Lighthouse validator remains unchanged and its tests pass. Wrong throttling/device settings and invalid/nonfinite benchmarks still throw. This is a qualified current-machine baseline, **not** a passing historical/paired performance-comparability gate; do not claim a speedup from it without comparable final-run calibration.

LCP node on all six runs: `div.h-full > div.absolute > picture > img.absolute`, the legacy responsive hero image. Its first responsive request is `/assets/responsive/d15ea8a22990a3ab48447c0857af525846fcfeb0d06d5947b0855a22125a5a22.avif` (196683 resource bytes). Example mobile run 2: renderer start 526.384ms, request 590.953ms, network end 600.238ms; status 200, AVIF, cache none. Node bounds/snippet, LCP discovery checklist, timing breakdown, full request table and trace are preserved per run. Observed network timestamps and simulated LCP are different quantities, not interchangeable.

Evidence root: `/home/ubuntu/repos/hero-slider-evidence/home-performance/`. `receipt.json` binds the original candidate receipt hash, source/package and pinned inputs. `driver.mjs` and `helper.mjs` retain the exact executed harness bytes; the committed driver was subsequently formatted and gained explicit run-wrapper persistence, without changing these measurements. For each `lighthouse/{mobile,desktop}-{1,2,3}` retain raw `.json`, `.html`, trace/devtools artifacts, `-evidence.json`, and `-run.json` (path/scenario/device/run/original LHR). The six metadata wrappers were also derived from the completed raw JSONs without recapturing. `lighthouse/summary.json` and `result.json` retain all medians/ranges.

Final focused verification (`node --test scripts/hero-evidence.test.mjs scripts/seo-lighthouse.test.mjs`):

```text
ℹ tests 36
ℹ pass 36
ℹ fail 0
```

No visible UI changes were made; no additional human visual inspection is claimed. Task 2 may proceed under the revised instruction, without treating this producer's transport as approved.
