# Homepage Hero Slider — final responsive evidence (2026-12-06)

**Status: PASS for the requested fixes, functional/browser checks and official VI gate. Performance is owner-qualified lab evidence; the unchanged strict performance gate remains OPEN.**

Minh's delegated decision explicitly approves the five added modulepreloads and changed producer bindings after the fixes. It also accepts the **previous paired** no-data deltas (+44 ms desktop LCP, +58 ms mobile FCP) as run-to-run noise given calibration drift. No Lighthouse tolerance, comparator rule relaxation or lazy hero loading was introduced.

**Remaining open:** the fresh producer has 21/36 calibration drifts and new no-data deltas of **+221.9 ms mobile LCP, +64.3 ms desktop LCP and +122.2 ms mobile FCP against the original Task 1 baseline**. These are not the earlier paired deltas. The raw strict guards still fail; this report does not expand the owner's original metric decision into an unqualified performance pass. All hero-layout median LCPs still improve on both devices. No deployment approval is claimed.

## Identity and evidence

- Branch: `devin/1796575594-hero-slider`.
- Final implementation/source producer: `5041c86ea5107f09182d9f7f62a62f595f3db822`, the single commit containing both fixes.
- The approval/report delivery commit is distinct and is reported at handoff. It does not rebuild or replace this producer.
- Earlier Task 14 harness/audit/font commits: `dc0e385`, `22abd2c`, `74a5fcb`, `1d931fd`; separate review fix: `4bfaad4c64a2dc47b8bfbe2314cb640bda76e4ad`.
- Evidence root: `/home/ubuntu/repos/hero-slider-evidence`; final clean package, source and 36-run capture: `/home/ubuntu/repos/hero-slider-evidence/final-owner`.
- Approved comparison/acceptance receipts: `/home/ubuntu/repos/hero-slider-evidence/final-owner-approved`.
- Release manifest SHA-256: `33fcd353a8b49032ee7e05d37072febd0f0cc94f4d84f1d62d91654ada8b77ff`.
- Vite manifest SHA-256: `9d9d156bcd26836fc594f2e9a3678e3dd1dfa80fd426b9c0ea385a7b18fd68e8`.
- Config/media identity: `63e5c45af5e5cecf231cb140e2950b88e6a78ada43bb3b64a9d311cc3456e895` / `91cc02e8a170879e6f74108a3b89157f7c28681c6747dfa7be4340db35c04f64`.
- Chrome for Testing **156.0.8078.4**, Lighthouse **13.6.0**, Node **v24.22.3**.
- Clock `2026-11-29T12:00:00.000Z`; browser locale `vi-VN`, timezone `Asia/Ho_Chi_Minh`. Original Task 1 seed/media/core fonts, immutable VI baseline and independent error control are preserved.
- Fresh isolated no-data DB for official VI/legacy performance; a separate live seeded CMS fixture supplies enabled layouts/admin. Test slides never enter the no-data fixture.

## Specification testing checklist

- [x] RED/GREEN final evidence guards reject missing baseline, screenshots, invalid metrics, wrong identities, missing rollback and non-MATCH VI.
- [x] Both reported UI problems fixed together; new regression tests went RED, then GREEN.
- [x] Controls clear the fixed contacts for all five layouts × 1920/768/390 × three scroll positions (45 native rectangle checks). No horizontal overflow.
- [x] Controls retain normal flow in chrome-free admin preview: three real iframe widths, no CTA/control intersection.
- [x] Center media has explicit clamp height/aspect/min-height; mobile copy/two-line heading reserve font space. Delayed font replay proves identical media rectangles before/after fonts.
- [x] Shared layout/picture/engine/preview tests, ESLint and TypeScript cover the final implementation.
- [x] `npm run check` refreshed after the final implementation and approval pin; its blank-site stage passes. Explicit standalone blank-site also ran earlier in Task 14. Fresh final i18n E2E passes.
- [x] Responsive-images, responsive-images-plugin, site-boundary, visual and negative mutation tests are covered by general gates; post-ledger visual/evidence/boundary subset passes.
- [x] Fresh `node scripts/check.mjs e2e hero`: real HTTP CRUD/lifecycle/schedule/reorder/bulk/archive/restore, locale clear/fallback, GET/HEAD, selected media and unsaved authenticated previews.
- [x] Arrows/dots, keyboard, focus retention with preventScroll, hover/focus pause, explicit pause/play, reduced motion, localized carousel/slide/live-region semantics.
- [x] Desktop/tablet/mobile image selection and positive media bounds, CTA links/legibility, no page overflow.
- [x] Fresh public screenshots: five layouts × three widths; separate unchanged legacy. Real seeded-admin list, VI/EN editor, focal/media warning, settings and all preview widths.
- [x] Official no-data VI comparison: complete MATCH/exit 0 using the new exact approved producer ledger.
- [x] Post-approval negative mutation tests remain intact and pass.
- [x] All 36 fresh Lighthouse reports retained: no-data and each enabled layout, n=3/device, medians/ranges and worse metrics below.
- [x] Actual old-binary rollback receipts retained for both required versions; seven migration checksums/capability 8 preserved.
- [x] Bootstrap/migration documentation, deterministic timezone, media-ID permission/bounds and real Apache admin/public header regression checks are covered by general gates.
- [ ] Strict automated performance acceptance: **OPEN**, 21/36 calibration drifts; owner-qualified interpretation is not a changed gate.
- [ ] Live hosting/deployment and field INP: **not performed or claimed**.

## Changes and focused output

`src/components/hero/hero-layouts.tsx` reserves center geometry and mobile copy space.
`src/components/hero/hero-slider-block.tsx` reserves center heading space and uses wrapping, dock-aware sticky controls below xl (5rem above the bottom); no dock means normal-flow controls. This avoids overlaying the CTA in a short preview iframe. Desktop controls stay in flow.
`tests/admin/hero-layouts.test.tsx` adds the layout/reservation regressions.

`docs/i18n-transport-assets.json`, its single pinned digest in `scripts/i18n-visual.mjs`, and `docs/i18n-visual.md` record only the authorized approval. Frozen fixtures and all comparator algorithms remain unchanged.

Focused final source tests (layout/engine/picture/preview), ESLint and `npx tsc --noEmit`:
```text
 Test Files  4 passed (4)
      Tests  44 passed (44)
OWNER_FIX_FINAL_STATIC_GREEN_EXIT=0
```

Fresh real hero E2E:
```text
HERO_CROSS_SURFACE_OK layouts=5 viewports=3 cases=15; real HTTP lifecycle; exact schedule boundaries; GET/HEAD heads; EN clear/fallback; selected media; frames/no overflow; real admin unsaved preview/no writes
ℹ tests 1
ℹ pass 1
ℹ fail 0
ℹ skipped 0
OWNER_HERO_EXIT=0
```

Post-ledger visual/evidence/boundary tests:
```text
ℹ tests 138
ℹ pass 138
ℹ fail 0
ℹ skipped 0
OWNER_NEGATIVE_BOUNDARY_EXIT=0
```

Logs: `task-14-owner-fixes-final-green.log`, `task-14-owner-hero.log`, `task-14-owner-negative.log`.
The earlier complete `1d931fd` general-gate receipts are retained as `task-14-check-frame-fixed.log` (190 files/1476 frontend tests; blank 177 files/1230 pass/8 existing skips; 1022 script/backend tests, zero failed/skipped), `task-14-blank-final.log` and `task-14-i18n-frame-fixed.log` (55/55, zero skipped). They are not relabelled as captures of `5041c86`.

### Final general-gate refresh

After the final implementation and ledger/digest changes, `npm run check`
completed successfully, including the same `blank-site` action selected by
`node scripts/check.mjs blank-site`. The already-passing identical stage was not
rerun immediately as a second standalone invocation. The earlier explicit
standalone log remains available above.

```text
 Test Files  190 passed (190)
      Tests  1478 passed (1478)
 Test Files  177 passed (177)
      Tests  1232 passed | 8 skipped (1240)
ℹ tests 1022
ℹ pass 1022
ℹ fail 0
ℹ skipped 0
OWNER_FULL_CHECK_EXIT=0
```

Fresh `node scripts/check.mjs e2e i18n` then completed:

```text
ℹ tests 55
ℹ pass 55
ℹ fail 0
ℹ skipped 0
OWNER_FULL_I18N_PIPELINE_EXIT=0
```

Both actual rollback receipts below were printed again by the refreshed full
check. The full log also retains all built-artifact browser test summaries.
Logs: `task-14-owner-full-check.log`, `task-14-owner-i18n.log`;
pipeline exit receipt: `task-14-owner-full-i18n.exit` = `0`.

## Official VI gate and delegated transport approval

All 31 DOM bytes, decoded pixels and geometry values are identical to the approved PR #30 producer: **zero new DOM/pixel/geometry deltas**. The 3,641 original-baseline pixels are exactly the prior approved differences, not new changes. All 62 semantic heads match. Removing only the five authorized logical additions leaves every prior ordered logical transport sequence unchanged.

Minh's delegated authority explicitly covers each observed added tag and the changed JS/stylesheet bindings:
```html
<link rel="modulepreload" as="script" crossorigin="" href="/assets/use-site-translation-Css9qIZt.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/hero-content-D2xDYEHv.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/hero-links-ASKhIK6i.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/motion-Bw4oo7VW.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/registry-ifzGF7q0.js">
```

The ledger preserves the original baseline and pins all 74 referenced candidate files, release/Vite manifests and 62 exact ordered arrays. Canonical declaration digest:
`73726dcb28a0fba6a4224a2fde46c2c02856251b407e83197a4e473c2229a5a9`.
Future source/build pairs are not approved. Hero code stays eager/modulepreloaded.

```sh
node scripts/hero-evidence.mjs compare-vi \
  --candidate /home/ubuntu/repos/hero-slider-evidence/final-owner \
  --out /home/ubuntu/repos/hero-slider-evidence/final-owner-approved
```

<details>
<summary>Complete official comparison output (exit 0)</summary>

```text
HERO_VI_BASELINE {"status":"MATCH","comparisonStatus":"MATCH","strictComparisonStatus":"DIFFERENT","cases":31,"changedPixels":3641,"differences":[{"key":"/:mobile:initial","differences":["head","clientHead"]},{"key":"/:mobile:carousel-5500","differences":["head","clientHead"]},{"key":"/:mobile:menu","differences":["head","clientHead"]},{"key":"/:mobile:search","differences":["head","clientHead"]},{"key":"/:desktop:initial","differences":["head","clientHead"]},{"key":"/:desktop:language","differences":["head","clientHead"]},{"key":"/:desktop:carousel-5500","differences":["head","clientHead"]},{"key":"/:desktop:menu","differences":["head","clientHead"]},{"key":"/:desktop:search","differences":["head","clientHead"]},{"key":"/products:mobile:initial","differences":["head","clientHead"]},{"key":"/products:desktop:initial","differences":["head","clientHead"]},{"key":"/products/notebooks:mobile:initial","differences":["head","clientHead"]},{"key":"/products/notebooks:desktop:initial","differences":["head","clientHead"]},{"key":"/products/bun-bo-hue-notebook:mobile:initial","differences":["head","clientHead"]},{"key":"/products/bun-bo-hue-notebook:mobile:gallery","differences":["head","clientHead"]},{"key":"/products/bun-bo-hue-notebook:mobile:gallery-next","differences":["head","clientHead"]},{"key":"/products/bun-bo-hue-notebook:desktop:initial","differences":["head","clientHead"]},{"key":"/products/bun-bo-hue-notebook:desktop:gallery","differences":["head","clientHead"]},{"key":"/products/bun-bo-hue-notebook:desktop:gallery-next","differences":["head","clientHead"]},{"key":"/collections:mobile:initial","differences":["head","clientHead"]},{"key":"/collections:desktop:initial","differences":["head","clientHead"]},{"key":"/collections/explore-vietnam:mobile:initial","differences":["head","clientHead"]},{"key":"/collections/explore-vietnam:desktop:initial","differences":["head","clientHead"]},{"key":"/blog:mobile:initial","differences":["head","clientHead"]},{"key":"/blog:desktop:initial","differences":["head","clientHead"]},{"key":"/blog/5-thoi-quen-viet-tay-de-song-cham-hon:mobile:initial","differences":["head","clientHead"]},{"key":"/blog/5-thoi-quen-viet-tay-de-song-cham-hon:desktop:initial","differences":["head","clientHead"]},{"key":"/about:mobile:initial","differences":["head","clientHead"]},{"key":"/about:desktop:initial","differences":["head","clientHead"]},{"key":"/contact:mobile:initial","differences":["head","clientHead"]},{"key":"/contact:desktop:initial","differences":["head","clientHead"]}],"ledgerError":null}
VI_PIXEL_DOM_GATE MATCH
OWNER_OFFICIAL_VI_EXIT=0
```
</details>

Raw heads, per-tag bindings/order/attribute/style inventories, logical additions and all strict triples:
`final-owner/transport-review/observations.json`. The initial pre-approval capture's NEEDS_APPROVAL/result and exit 1 are retained, not overwritten. The unchanged official compare now prints MATCH. Approval changes exactly one comparator digest literal; package/archive bytes and detached source remain unchanged.

## Lighthouse: qualified lab evidence

All medians are n=3/device/scenario. Mobile uses the original Lighthouse 412×823 emulation, desktop 1350×940; screenshot widths are a separate 1920/768/390 matrix. Same original seed/media/font/clock/config; all enabled layouts use identical CMS media/settings except layout, normal motion and autoplay. No-data keeps the original legacy hero, so this is a whole-scenario comparison, not an isolated claim about CSS or identical LCP assets. This is not field INP.

| Scenario | Mobile LCP ms | Mobile score | Desktop LCP ms | Desktop score |
| --- | --- | --- | --- | --- |
| Task 1 baseline | 14972.7 | 0.59 | 2911.8 | 0.83 |
| legacy | 15194.6 | 0.62 | 2976.2 | 0.82 |
| split | 11442.4 | 0.64 | 2336.1 | 0.87 |
| fullwidth | 11838.1 | 0.51 | 2344.8 | 0.86 |
| center | 11418.4 | 0.62 | 2318.0 | 0.87 |
| showcase | 10557.0 | 0.56 | 2317.9 | 0.87 |
| editorial | 11523.3 | 0.62 | 2345.4 | 0.87 |


### All requested metric medians and ranges

Milliseconds except unitless CLS/score; brackets show min–max across all three runs. Accessibility/best-practices/SEO medians remain 0.96/0.96/1.00 in every cell.

| Scenario | Device | LCP | FCP | CLS | TBT | Speed index | Score |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Task 1 baseline | mobile | 14972.7 [14038.0–14992.4] | 2672.3 [1533.2–2758.5] | 0.000000 [0.000000–0.000000] | 485.0 [327.0–504.5] | 4315.1 [3876.6–4722.5] | 0.59 [0.57–0.61] |
| Task 1 baseline | desktop | 2911.8 [2907.1–2954.4] | 433.2 [432.8–433.3] | 0.021788 [0.021788–0.022679] | 23.0 [19.0–67.5] | 1381.8 [1349.7–1482.6] | 0.83 [0.82–0.83] |
| legacy | mobile | 15194.6 [13355.1–15323.8] | 2794.5 [1533.8–2836.0] | 0.000000 [0.000000–0.003406] | 371.0 [302.5–461.5] | 3528.6 [3448.5–4124.7] | 0.62 [0.61–0.62] |
| legacy | desktop | 2976.2 [2968.4–3129.8] | 433.9 [432.6–434.4] | 0.021788 [0.021788–0.021788] | 47.5 [30.0–301.6] | 1478.5 [1361.3–1703.0] | 0.82 [0.68–0.82] |
| split | mobile | 11442.4 [10729.3–11577.9] | 1537.2 [1535.6–2911.8] | 0.000190 [0.000000–0.000378] | 400.5 [325.5–474.0] | 3825.5 [3683.9–3964.0] | 0.64 [0.56–0.66] |
| split | desktop | 2336.1 [2335.2–2591.4] | 433.8 [432.7–441.1] | 0.003419 [0.003411–0.003419] | 44.5 [35.5–160.5] | 1211.0 [1062.5–1578.1] | 0.87 [0.80–0.88] |
| fullwidth | mobile | 11838.1 [10358.6–12001.1] | 2823.6 [2780.1–2836.8] | 0.000378 [0.000378–0.071554] | 683.5 [542.0–788.0] | 4025.6 [3958.9–4170.7] | 0.51 [0.50–0.54] |
| fullwidth | desktop | 2344.8 [2330.1–2493.4] | 434.3 [432.2–442.8] | 0.000145 [0.000145–0.000148] | 51.0 [20.0–119.1] | 1456.2 [1408.7–1633.4] | 0.86 [0.83–0.87] |
| center | mobile | 11418.4 [11020.6–11559.0] | 1533.6 [1532.4–1535.9] | 0.000367 [0.000000–0.000367] | 456.5 [454.0–935.5] | 3466.2 [2966.7–3488.3] | 0.62 [0.52–0.63] |
| center | desktop | 2318.0 [2316.0–2337.4] | 434.3 [433.5–435.5] | 0.000145 [0.000145–0.000145] | 44.5 [24.0–55.5] | 1129.8 [1121.0–1154.0] | 0.87 [0.87–0.87] |
| showcase | mobile | 10557.0 [10553.7–11568.3] | 2793.2 [1534.1–2801.8] | 0.000319 [0.000000–0.000319] | 553.0 [166.5–633.0] | 3878.7 [3713.4–4132.5] | 0.56 [0.55–0.67] |
| showcase | desktop | 2317.9 [2309.7–2447.3] | 432.0 [431.9–432.3] | 0.000189 [0.000189–0.000189] | 16.5 [15.5–127.5] | 1297.1 [1289.4–1831.1] | 0.87 [0.82–0.87] |
| editorial | mobile | 11523.3 [11448.9–11589.8] | 2822.6 [2797.7–2876.5] | 0.000000 [0.000000–0.000570] | 325.5 [316.0–338.0] | 3513.0 [3500.6–3617.2] | 0.62 [0.62–0.62] |
| editorial | desktop | 2345.4 [2318.5–2360.0] | 432.1 [431.9–433.7] | 0.001029 [0.001029–0.001029] | 19.0 [16.0–26.5] | 1204.4 [1024.8–1321.3] | 0.87 [0.87–0.87] |


### Every worse median versus original Task 1

No tolerance is added, including for tiny FCP differences. All raw deltas/ranges are in `final-owner/final-bundle.json` → `performanceComparison`.

| Scenario | Device | Worse metric: delta |
| --- | --- | --- |
| legacy | mobile | largest-contentful-paint: +221.9; first-contentful-paint: +122.2 |
| legacy | desktop | largest-contentful-paint: +64.3; first-contentful-paint: +0.6; total-blocking-time: +24.5; speed-index: +96.6; performance: -0.01 |
| split | mobile | cumulative-layout-shift: +0.000190 |
| split | desktop | first-contentful-paint: +0.6; total-blocking-time: +21.5 |
| fullwidth | mobile | first-contentful-paint: +151.3; cumulative-layout-shift: +0.000378; total-blocking-time: +198.5; performance: -0.08 |
| fullwidth | desktop | first-contentful-paint: +1.1; total-blocking-time: +28.0; speed-index: +74.4 |
| center | mobile | cumulative-layout-shift: +0.000367 |
| center | desktop | first-contentful-paint: +1.0; total-blocking-time: +21.5 |
| showcase | mobile | first-contentful-paint: +121.0; cumulative-layout-shift: +0.000319; total-blocking-time: +68.0; performance: -0.03 |
| showcase | desktop | None |
| editorial | mobile | first-contentful-paint: +150.3 |
| editorial | desktop | None |


### Calibration and owner qualification

The owner accepted the earlier paired +44ms no-data desktop LCP and +58ms no-data mobile FCP as run-to-run noise given calibration drift. The paired replay is retained in `paired-baseline` / `paired-current` and `task-14-paired-{baseline,current}.log`; the earlier original matrix is retained at `final-fixed`. That decision is recorded exactly, not converted into a tolerance or a causal claim about the new measurements.

The fresh source has **21/36 CALIBRATION_DRIFT**. Fresh no-data deltas (+221.9ms mobile LCP, +64.3ms desktop LCP, +122.2ms mobile FCP) differ from the earlier paired values. Fullwidth/mobile TBT also has a worse median. The new cohort is not a clean calibration pass; no new claim that host contention or random noise caused any specific delta is made. Strict calibration/remaining worse-metric acceptance stays explicitly open rather than silently broadening the owner's decision.

| Scenario | Calibration MATCH | Drifted device/run: benchmarkIndex |
| --- | --- | --- |
| legacy | 1/6 | mobile/1: 1164.5; mobile/2: 1140.5; mobile/3: 1347; desktop/2: 770.5; desktop/3: 859.5 |
| split | 2/6 | mobile/1: 1620; mobile/2: 1345; mobile/3: 1100.5; desktop/3: 1105 |
| fullwidth | 2/6 | mobile/1: 626; mobile/3: 863; desktop/2: 1317.5; desktop/3: 1408.5 |
| center | 2/6 | mobile/1: 740; mobile/2: 1383.5; desktop/2: 1522.5; desktop/3: 1550.5 |
| showcase | 4/6 | mobile/1: 1561.5; mobile/3: 1321.5 |
| editorial | 4/6 | desktop/1: 947.5; desktop/3: 1553 |


Raw JSON, HTML, traces, DevTools logs, LCP element/discovery/breakdown, network/CPU, font replay and settings validations are under `final-owner/lighthouse*/`. Every run is retained, including outliers.

### LCP discovery and font replay

The fresh discovery audit identifies the selected hero image, eager and
`fetchpriority="high"`, for enabled layouts. Legacy is eager without a high-priority
hint. None is discoverable in the initial document (CSR). Each report retains
the exact node/snippet and discovery checklist. Historical LCP nodes can have
zero-sized rectangles after autoplay replaces them; they are not live-frame
proof. The separate browser checks verify positive media bounds.

All 36 fresh reports have zero font violations and no Lighthouse runtime error.
The frozen 12-resource application archive remains
`a9445a3f74910d24bf24b267764d4274d681c77e3376792857ec07a22d5404b6`.
The separate Maps-frame archive is
`c7e56e84879f65aa37c9cc2229a0ca9504f1cfabb17cddd6a93db864b913d7c2`
(`map-fonts/manifest.json`, 117 resources: 2 CSS and 115 fonts). Its replay is
restricted to a direct HTTPS Google Maps embed whose parent origin is the
audited app. It cannot override application fonts or authorize unknown
main-frame/foreign-frame requests. Resource hashes and frame ownership remain
strictly checked; focused negative tests are retained. The archive pins lab
inputs, not application layout or animation timing.

### Center/mobile CLS fix

- Previous center/mobile median: **0.03852790587907066**.
- Fresh runs: **0.00036680343221942, 0.00036680343221942, 0**.
- Fresh median: **0.00036680343221942**, range **0–0.00036680343221942** (about 99% lower, not zero).
- Fresh center/desktop median: **0.0001452553182535696**.
- Fresh no-data CLS medians: mobile **0**, desktop **0.02178785005475167**.

The native final-producer check holds archived font bodies until `document.fonts.status === "loading"`, measures media, then releases fonts and awaits readiness. Media remains exactly **x=0, y=453, width=390, height=288**. The remaining nonzero mobile Lighthouse attribution is the H1, not the media container (see `lighthouse-center/mobile-1.json` → `cls-culprits-insight`). Reservation does not hide content or disable motion.

## Real browser, screenshots and integrity

**Visual check passed:** all 15 final-producer public states and three native previews were inspected, plus final list, VI/EN editor, settings and settled legacy. Contact/control bounds never intersect in 45 native scroll checks; no horizontal overflow. Actual preview controls remain static and do not cover the CTA. Contact sheets: `final-owner/inspection/{split,fullwidth,center,showcase,editorial}.png`.

Public images are deliberately distinct existing assets to prove art direction; these are test fixtures, not proposed publication artwork. Native public captures use normal motion with the carousel explicitly paused; the earlier automated collector also retains reduced-motion screenshots separately. Admin's 1600×800 desktop upload deliberately exposes the resolution warning. Editor metadata is formatted and unknown identities are not invented.

### All 15 public screenshots

Absolute directory: `/home/ubuntu/repos/hero-slider-evidence/final-owner/native-check/screenshots/`. Each column links the exact file.

| Layout | 1920 | 768 | 390 |
| --- | --- | --- | --- |
| split | [1920](../../../../hero-slider-evidence/final-owner/native-check/screenshots/split-1920.png) | [768](../../../../hero-slider-evidence/final-owner/native-check/screenshots/split-768.png) | [390](../../../../hero-slider-evidence/final-owner/native-check/screenshots/split-390.png) |
| fullwidth | [1920](../../../../hero-slider-evidence/final-owner/native-check/screenshots/fullwidth-1920.png) | [768](../../../../hero-slider-evidence/final-owner/native-check/screenshots/fullwidth-768.png) | [390](../../../../hero-slider-evidence/final-owner/native-check/screenshots/fullwidth-390.png) |
| center | [1920](../../../../hero-slider-evidence/final-owner/native-check/screenshots/center-1920.png) | [768](../../../../hero-slider-evidence/final-owner/native-check/screenshots/center-768.png) | [390](../../../../hero-slider-evidence/final-owner/native-check/screenshots/center-390.png) |
| showcase | [1920](../../../../hero-slider-evidence/final-owner/native-check/screenshots/showcase-1920.png) | [768](../../../../hero-slider-evidence/final-owner/native-check/screenshots/showcase-768.png) | [390](../../../../hero-slider-evidence/final-owner/native-check/screenshots/showcase-390.png) |
| editorial | [1920](../../../../hero-slider-evidence/final-owner/native-check/screenshots/editorial-1920.png) | [768](../../../../hero-slider-evidence/final-owner/native-check/screenshots/editorial-768.png) | [390](../../../../hero-slider-evidence/final-owner/native-check/screenshots/editorial-390.png) |


Legacy: [Settled legacy fallback, 1440×1000](../../../../hero-slider-evidence/final-owner/vi-capture/00-desktop-initial.png). Its SHA-256 is `560573465bce7f2b791012c7d79b1c8b19e6de4abd6b2a2339a875263954cd66`. The collector's separate `screenshots/legacy.png` is retained but catches entrance motion early; it is not substituted for this settled no-data evidence.

### Admin screenshot paths

Absolute base: `/home/ubuntu/repos/hero-slider-evidence/final-owner`. Preview links below are frame-detail crops of the normal-motion native captures (original full-page files retained at `native-check/screenshots/preview-{1920,768,390}.png`; crop rectangles/hashes in `inspection/preview-crops.json`); `screenshots/admin-preview-{1920,768,390}.png` additionally retains the reduced-motion collector captures.

| Screen | File |
| --- | --- |
| admin-list | [admin-list](../../../../hero-slider-evidence/final-owner/screenshots/admin-list.png) |
| admin-editor-vi | [admin-editor-vi](../../../../hero-slider-evidence/final-owner/screenshots/admin-editor-vi.png) |
| admin-editor-en | [admin-editor-en](../../../../hero-slider-evidence/final-owner/screenshots/admin-editor-en.png) |
| admin-settings | [admin-settings](../../../../hero-slider-evidence/final-owner/screenshots/admin-settings.png) |
| admin-preview-1920 | [1920](../../../../hero-slider-evidence/final-owner/inspection/preview-1920-detail.png) |
| admin-preview-768 | [768](../../../../hero-slider-evidence/final-owner/inspection/preview-768-detail.png) |
| admin-preview-390 | [390](../../../../hero-slider-evidence/final-owner/inspection/preview-390-detail.png) |


The collector retained **17** exact known baseline ViewTransition page errors, **0** new unexpected uncaught errors and **0** CMS preview writes. It listens to pageerror, not every console/network event. Additional E2E checks provide separate browser coverage. No baseline error was recast as a new pass.

Integrity and unchanged strict-guard output:
```text
FINAL_FILES_VERIFIED screenshots=23 nativeImages=18 packageBytesUnchanged=true comparatorChange=EXACTLY_ONE_APPROVED_DIGEST_LITERAL
NATIVE_FINAL_PRODUCER_VERIFIED source=5041c86ea5107f09182d9f7f62a62f595f3db822 geometryCases=45 previews=3 fontMediaDelta=0
CENTER_MOBILE_CLS [{"run":1,"cls":0.00036680343221942},{"run":2,"cls":0.00036680343221942},{"run":3,"cls":0}]
STRICT_FINAL_GATE assertFinalEvidence FAIL Final calibration must MATCH; CALIBRATION_DRIFT is not accepted
STRICT_FINAL_GATE assertFinalBundle FAIL CALIBRATION_DRIFT is not accepted
QUALIFIED_OWNER_ACCEPTANCE_RECORDED calibrationDrift=21/36; strict guards unchanged; remaining performance qualification explicit
```

The validation script exits 0 for evidence integrity, not a strict performance pass. `final-owner-approved/acceptance.json` records both failed strict assertions and the qualified owner decision explicitly. It retains hashes for all 18 native images; the raw bundle retains the 23 collector PNG hashes.

## Rollback and hosting limits

Actual old-binary outputs retained from the full general gate:
```text
HERO_ACTUAL_ROLLBACK_OK bd45a06664f15ce07cabb1e5e39777568e547371; seven-ledger readable; public/admin; old seed no-op; no migrate; DDL rejected; hero/media/EN-clear/markers preserved
HERO_ACTUAL_ROLLBACK_OK 721a6ec430e803eb6bdb84066440d3840191599e; seven-ledger readable; public/admin; old seed no-op; no migrate; DDL rejected; hero/media/EN-clear/markers preserved
```

The binaries were rebuilt and source-verified; evidence includes source-file counts and binary hashes. Seven checksum-ledger rows and capability 8, media/hero/EN-clear/markers are preserved. Both roots are required for the gate, not optional skips.

No production operations, history rewrite, deployment or workflow change. Real local Apache assertions are not a live-host check. Deployment, live backup/restore and field performance remain unverified and require Minh's confirmation. JPEG/PNG EXIF stripping remains the documented follow-up; no runtime image-transform dependency was added.

## Handoff

Implementation, native UI, general checks and official approved VI requirements are met. Performance remains qualified/open as stated; do not represent the unchanged strict assertions as green. Approval-only documentation does not create another producer. A future merge/rebuild that changes source/UI requires affected evidence refresh and fresh binding approval.
