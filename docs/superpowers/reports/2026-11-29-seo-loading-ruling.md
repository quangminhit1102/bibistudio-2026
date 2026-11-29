# Ruled pre-JS loading gate and capped Lighthouse retries

## Scope and controller ruling

Subsequent Task 8 [structure re-review hardening](2026-11-29-seo-structure-review.md)
is committed at `97bf37d5188bbe10bfb2a9dc2d81263e0841366d`: twelve unit tests and
all ten artifact routes pass exterior/meta/main-source checks. The compact
structure/parity indexes now pin that stronger harness; the original hash below
is retained as historical evidence. Minh must review the controller's pre-JS ruling.

Compare main `a6df248d65d6e21f933b4a3b0b08fd7bf5bc4a1f` with the unchanged
branch application artifact `ac29dd5e62b410b76502b64c844955162265c236`.
Subsequent changes are measurement tooling, tests and evidence only. No optional
performance candidate, UI/effect, application, build configuration or dependency
change is part of this follow-up.

The controller's pre-JS gate requires identical body bytes; stylesheet links and
order; built CSS bytes; inline styles/font-face; font links and non-JS preloads;
viewport/theme-color. Every executable script must be module or effective
async/defer, and no new render-blocking element is permitted. JSON-LD remains
approved non-executable SEO metadata. Inline classic scripts do not become
nonblocking merely by adding async/defer; explicit `blocking=render` is rejected.

Hashed nonblocking scripts/modulepreloads and their order are reported, not
failed solely for changed hashes. Every per-route membership addition/removal
must have an explicit SEO/Task-6 explanation. Missing Vite mappings, external or
unexplained/non-SEO chunks fail. Source checks still reject other runtime changes
outside SEO/head/handoff and the previously approved two Task-6 parsing helpers.

Reason: this is certification of the pre-JS shell, not arbitrary JS-executed
loading behavior. It does not replace source review or sampled parity. Historical
literal-hash FAIL evidence is preserved; the ruling does not rewrite that result.

## Chunk attribution

Shared chunks have a Vite `name` rather than a module-level `src` list. The audit
resolves the served URLs through the actual manifests, reports those names, and
maps the changed membership to source by inspecting source and compiled code.
It never infers a source solely by stripping a filename hash.

- **Removed `seo` modulepreload**: `src/lib/seo.ts`'s legacy shared builders were
  removed/replaced by shared head-model adapters. The replacement SEO adapters
  and `backend/src/seo/model.ts` code are compiled into the existing
  `content-adapter` chunk in the entry's eager graph. This is not removal of
  rendered SEO or an application UI chunk.
- **Removed `content-seo` modulepreload**: the unchanged `resolveSeo` helper from
  `src/lib/content-seo.ts` is now eagerly consumed by the SEO adapter and folded
  into existing `content-adapter`. The original helper's compiled function body
  is present there, not omitted.
- **No added script/modulepreload source name.** The module entry remains
  `cpanel.html`. Full membership/order and byte hashes are in the index/raw
  evidence. JS order is reported, not part of the critical-resource order gate.

Existing chunk hashes also reflect changed import targets, SEO-driven
tree-shaking and bundling. `site` no longer needs the old standalone builder's
`siteUrl` export; `catalogue-attributes` has only its import hash changed after
hash normalization. `catalogue-taxonomy` and `content-adapter` sources are
unchanged; the latter additionally contains the new SEO code. The route audit
compares non-head runtime, treating property keys as keys rather than references
to old title/description bindings. Actual body references are still retained.
The only other changed client-runtime sources are the two approved Task-6
inert-parsing helpers. No non-SEO membership exception is silently added.

## Retry protocol

Only the eight benchmark-invalid cells are recollected. The primary result uses
**at most three paired attempts per cell**. A rejected pair contributes neither
half. Valid pairs are never replaced based on scores. Roles alternate first
position on successive pairs, with the original 10-second spacing.

**Protocol deviation:** the collector mistakenly interpreted the cap as three
rounds of up to three pairs. It collected five extra pairs (ten audits) across
four cells. These are retained but quarantined: only pair indices 1–3 establish
primary validity. Four cells therefore remain invalid. The raw manifest's
`VALID` status refers to the erroneous extended policy, NOT the primary table.
The executed collector is preserved byte-for-byte for review; no further
collection was run. A future collection requires explicit new authorization.

The original twelve fully validated cells keep their three-pair data. Product
mobile now has the newly requested three valid pairs, not a new seven-run claim.
Every attempted audit, rejection, command, report, trace, log and checksum remains
available. Exact Lighthouse 13.6.0 / Chrome 156.0.8078.4 settings and the original
benchmark bounds are unchanged: mobile reference 2219, desktop 2221.5, ±25%;
paired maximum ratio 1.20. The Chrome binary checksum must also match the prior
collection. Benchmark validity is not a claim that every score exceeds 95.

## Evidence and retained limits

- Structure: `docs/seo-structure-task8.json`, raw workspace
  `task-8-structure-ruled.json`; source and Vite manifest hashes included.
- Final table/provenance: `docs/seo-followup-merged.json`; original collection is
  nested separately rather than overwritten or mixed into accepted rerun pairs.
- Retry raw evidence: workspace `task-9-lighthouse-retry/manifest.json` and
  `task-9-retry.log`; collector source/hash is recorded in the index.
- Sampled parity remains the prior **20 cases / 180 pairs per control/branch**
  PASS at this unchanged application artifact. It was not rerun without changed
  application inputs. Videos remain at
  `task-8-merged-matrix/populated/candidate/review.html`.

No performance fix was applied. Original seven-run raw medians and offline
Lantern diagnosis remain in the previous report, with their qualifications.
Human animation approval, exhaustive JS-executed loading/FOUC, warm-cache and
real hosting certification remain unclaimed. No production/cPanel/SSH/deploy or
workflow-dispatch action is authorized or performed.

## Results

### Structure: 10/10 PASS under the ruled gate

All body bytes, critical head resources, nine built CSS files and media bytes
match. Executable scripts are nonblocking on both sides. Route runtime checks
pass; outside-boundary runtime changes are limited to the approved Task-6
helpers. `src/platform/site-contract.ts` changes are type-only; hosting/robots
changes are reported separately, not disguised as client chunks.

Every row's delta is **modulepreload membership**, not deleted application code.
Script membership remains `cpanel.html` on both sides.

| Route                                         | Structure | Added chunks | Removed chunks       |
| --------------------------------------------- | --------- | ------------ | -------------------- |
| `/`                                           | PASS      | none         | `seo`, `content-seo` |
| `/products`                                   | PASS      | none         | `seo`, `content-seo` |
| `/products/notebooks`                         | PASS      | none         | `seo`, `content-seo` |
| `/products/bun-bo-hue-notebook`               | PASS      | none         | `seo`, `content-seo` |
| `/collections`                                | PASS      | none         | `seo`, `content-seo` |
| `/collections/explore-vietnam`                | PASS      | none         | `seo`, `content-seo` |
| `/blog`                                       | PASS      | none         | `seo`, `content-seo` |
| `/blog/5-thoi-quen-viet-tay-de-song-cham-hon` | PASS      | none         | `seo`, `content-seo` |
| `/about`                                      | PASS      | none         | `seo`, `content-seo` |
| `/contact`                                    | PASS      | none         | `seo`, `content-seo` |

The two explanations in **Chunk attribution** apply to each row. They are
repeated in each route's machine-readable evidence. No unexplained source is
accepted. Shared membership vectors are deduplicated only in the compact index;
the raw evidence retains both full vectors per route.

Harness SHA-256:
`a9a8191f23da4dfc8251d24b7f752224c3dda5668bce03f3470e2d7dff91e6f6`.

### Retry outcome: four cells remain invalid within the cap

**58 fresh audits / 29 pairs collected; five excess pairs quarantined.** Of the
first 24 pairs (three per cell), 20 pass and four fail. Four cells reach three
valid pairs, four reach only two. Together with the original twelve valid cells,
the final table is **16/20 VALID**. Zero runtime failures; zero production-domain
requests in all new logs. The raw extended collection reached three valid pairs
in every cell, but that does not override the requested cap. No median is claimed
for an invalid cell. All 186 collected audits remain available historically.

| Recollected cell   | Pairs tried | Valid pairs | Rounds used |
| ------------------ | ----------: | ----------: | ----------: |
| Home desktop       |           5 |           2 |           2 |
| Product mobile     |           3 |           3 |           1 |
| Product desktop    |           4 |           2 |           2 |
| Collections mobile |           3 |           3 |           1 |
| Collection desktop |           4 |           2 |           2 |
| Article mobile     |           3 |           3 |           1 |
| Contact mobile     |           4 |           2 |           2 |
| Contact desktop    |           3 |           3 |           1 |

### Final 20-cell table

Category medians /100, **main → branch**. P = Performance, A = Accessibility,
BP = Best Practices, AG = agentic-browsing. Validity means the settings and
benchmark gate passed; **the >95-every-category target is still NOT MET**.

**Task 9 re-review Important 1:** mobile Performance deltas are dominated by
Lantern's bimodal simulated FCP mode (approximately **1.4s versus 3.1s**), not
isolated application improvements. **No mobile Performance delta is presented
as a gain**, including product **63→68**. **Blog mobile −6**,
**explore-vietnam mobile −3** and **contact desktop −1** are observed regressions,
not waived or dismissed as noise. This explanation does not clear those deltas
or establish a safe performance candidate.

| Route                                       | Device  | Validity | Valid pairs |     P |       A |      BP |     SEO |     AG |
| ------------------------------------------- | ------- | -------- | ----------: | ----: | ------: | ------: | ------: | -----: |
| /                                           | mobile  | VALID    |           3 | 61→63 |   96→96 |   96→96 | 100→100 | 50→100 |
| /                                           | desktop | INVALID  |           2 |   N/A |     N/A |     N/A |     N/A |    N/A |
| /products                                   | mobile  | VALID    |           3 | 64→66 |   98→98 | 100→100 | 100→100 | 50→100 |
| /products                                   | desktop | VALID    |           3 | 99→99 |   98→98 | 100→100 | 100→100 | 50→100 |
| /products/notebooks                         | mobile  | VALID    |           3 | 66→65 |   98→98 | 100→100 | 100→100 | 50→100 |
| /products/notebooks                         | desktop | VALID    |           3 | 85→87 |   98→98 | 100→100 | 100→100 | 50→100 |
| /products/bun-bo-hue-notebook               | mobile  | VALID    |           3 | 63→68 |   96→96 | 100→100 | 100→100 | 50→100 |
| /products/bun-bo-hue-notebook               | desktop | INVALID  |           2 |   N/A |     N/A |     N/A |     N/A |    N/A |
| /collections                                | mobile  | VALID    |           3 | 69→69 |   96→96 | 100→100 | 100→100 | 50→100 |
| /collections                                | desktop | VALID    |           3 | 89→90 |   96→96 | 100→100 | 100→100 | 50→100 |
| /collections/explore-vietnam                | mobile  | VALID    |           3 | 66→63 |   96→96 | 100→100 | 100→100 | 50→100 |
| /collections/explore-vietnam                | desktop | INVALID  |           2 |   N/A |     N/A |     N/A |     N/A |    N/A |
| /blog                                       | mobile  | VALID    |           3 | 72→66 |   96→96 | 100→100 | 100→100 | 50→100 |
| /blog                                       | desktop | VALID    |           3 | 87→88 |   96→96 | 100→100 | 100→100 | 50→100 |
| /blog/5-thoi-quen-viet-tay-de-song-cham-hon | mobile  | VALID    |           3 | 68→68 |   96→96 |  77→100 | 100→100 | 50→100 |
| /blog/5-thoi-quen-viet-tay-de-song-cham-hon | desktop | VALID    |           3 | 94→95 |   96→96 |  77→100 | 100→100 | 50→100 |
| /about                                      | mobile  | VALID    |           3 | 72→71 | 100→100 | 100→100 | 100→100 | 50→100 |
| /about                                      | desktop | VALID    |           3 | 90→90 | 100→100 | 100→100 | 100→100 | 50→100 |
| /contact                                    | mobile  | INVALID  |           2 |   N/A |     N/A |     N/A |     N/A |    N/A |
| /contact                                    | desktop | VALID    |           3 | 96→95 |   96→96 | 100→100 | 100→100 | 50→100 |

### Checks

```text
ℹ tests 9
ℹ pass 9
ℹ fail 0
FINAL_VALIDATION INCOMPLETE cells 16 /20 retryAudits 58 rejectedPairs 5 runtimeFailures 0 productionRequests 0
STRUCTURE PASS routes 10 CSS true harness a9a8191f23da4dfc8251d24b7f752224c3dda5668bce03f3470e2d7dff91e6f6
CHUNK_PROVENANCE_PASS: unchanged resolveSeo body moved content-seo→content-adapter; four source files unchanged.
```

Scoped ESLint exited 0. The full build/check and pixel matrix were not repeated
without changed application inputs; the new structural CLI was run against all
ten served routes and the new policy tests include empty/error/negative cases.
