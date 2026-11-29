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
  condition selecting the fast mode remains unverified.** No stronger causal
  claim is made.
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

## Queued current-main integration

Normal merge of `origin/main` (`a6df248`), full `npm run check`, release build,
full sampled parity and Lighthouse/settings revalidation are not yet complete
at this checkpoint. No hosting, production, SSH or cPanel action is authorized
or performed.
