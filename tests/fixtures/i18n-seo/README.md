# PR 2 immutable Vietnamese control

`vi-baseline.json` is generated from the clean merged-main commit
`6cbe6179978f5fd6ae8996bdd0bb872cbdd807ee`, not from this branch. Do not refresh
it when implementing PR 2. The Vitest test pins its SHA-256:
`e420e1cb3113967d5b8e7acb2aad67248c1f5ef3184a0999d73750244342b76c`.

The fixture retains the main release's exact HTML shell, SEO snapshot, public
content seed, resolved pages/head models and 21 complete raw HTTP responses.
Those responses were independently checked against both public original-URI
and `/api/seo/render?path=...` transports. Ten public route types, blog page 2,
unknown paths, invalid/default locale prefixes and missing dynamic slugs are
included. The backend regression replays 84 VI GET/HEAD responses and checks
another 24 prefixed-miss GET/HEAD 404s, including `/en/admin`.

All database work uses isolated test schemas. The clock and product/post
created/updated timestamps are fixed explicitly before capture/replay; no
response normalization masks timestamps. No credentials are retained here.

## Approved deltas, not an ignored head

The current default site's `makeSeoSite(...)` output is checked independently.
The HTTP test freshly builds the current cPanel shell and generates the current
SEO snapshot with `writeSeoSite`, then compares both to main before serving the
current inputs. Eight-character Vite hashes in known asset nodes' original
head attributes may differ. Apart from the explicitly approved provider preload
exception below, node order, basenames, foreign URLs, favicon, other attributes
and body bytes remain strict. Known chunk names come from main's archived Vite
manifest, not the candidate.

`vi-headers.json` supplements (does not rewrite) the original golden fixture.
It was independently captured from the same pinned-main release, after proving
all original 21 responses still matched byte-for-byte. It pins robots,
content-type, cache-control and location (including absent values) for every
GET/HEAD request through both transports, plus the prefixed misses' bodies:
108 responses total. The backend pins both fixture hashes. Supplemental SHA-256:
`22c32278755d5f5aba18e7d8b0b8319ece2af94500a604591e9758bf13adc4ef`.

Locale/schema upgrades are atomic within each document: either every eligible
node retains its original bytes, or all receive the approved upgrade. Mixed
`vi`/`vi_VN` and partially upgraded schemas reject. Alternate links must follow
the charset meta. Every eligibility/publication vector is checked separately.

`head-delta.mjs` compares the **entire original response**, preserving HTML/body,
head order, assets, attributes, whitespace and JSON serialization. The only
optional exceptions are:

- With `providerPreloads: true`, replace exactly the `i18nInstance` modulepreload
  with contiguous `i18next`, `preload-helper`, and `site` modulepreloads, in that
  order. Each retains the original tag's attributes/serialization, an
  eight-character Vite hash, and the exact original position and indentation.
  Other assets and all non-asset bytes remain strict; the frozen fixture is
  unchanged. Mutation tests reject missing/duplicate/reordered chunks, altered
  attributes/URLs, unrelated entry/preload/stylesheet changes and extra assets.
  This exception was approved for removal of react-i18next's global instance
  registration after measuring cold VI startup against Task 4 (`b5f8505`):
  219,238 → 219,787 gzip JS bytes (+549 B), 44 → 46 JS requests (+2).
- Exactly `og:locale` content `vi` → `vi_VN`, keeping its other bytes.
- Append `"inLanguage":"vi"` as the last property of an existing root JSON-LD
  page-level object (`WebSite`, `WebPage`, `Article`, `CollectionPage`), with a
  comma only when needed. Organization, Product and BreadcrumbList stay unchanged.
  Existing language fields stay byte-identical; no
  object is added, removed, reordered or reserialized.
- Add the caller's explicitly authorized alternate cluster, with unique
  `vi`/`en`/`x-default` languages, the original canonical origin, correct VI and
  x-default targets, and the matching `/en` target. The original baseline
  remains valid with no added links. No EN cluster is implicitly authorized.
  Per-page production fixtures allow at most VI/x-default, never EN.

Task 8 localizes the 24 prefixed-miss responses without changing either frozen
fixture. Those EN-only assertions require literal `lang="en"`, EN self-canonical
and og:url, `og:locale="en_US"`, noindex meta, no alternates and the original
status/headers. Only these asserted language/canonical source spans are restored
to their pinned values before the same strict whole-document comparison. Title,
description, organization, body, assets, CSP and all remaining bytes remain pinned.
Mutation controls reject wrong language/OG locale and body drift. None of this
normalization applies to the 84 VI responses.

The HTML parser only locates original source spans; it never serializes the
document for comparison. Parser-repaired stray head content, extra/duplicate
attributes, foreign scripts, changed icons, JSON reformatting and changes
outside the approved spans reject. The frontend adapter is checked separately
against the pinned main head models using an independent frozen serialization.

`policy.ts` is **test data**, not the future production implementation. It pins
Minh's readiness/publication contract, including raw EN versus VI fallback,
whitespace/partial/missing fields, products without SEO overrides, default-only
sites, unavailable DB, missing pages and all three blog forms. In production
PR 2, complete EN is still noindex and not advertised. A hypothetical approved
publication fixture enables all three outputs together; blogs never opt in.

The existing `tests/admin/i18n-routing.test.tsx` and
`tests/fixtures/main-root-head.ts` remain the root-head regression control.
The former includes `/unknown`, `/foo/bar`, `/about/x`, `/admin/nope`, `/vi`,
`/vi/about`, `/fr/about`, `/vi/products/sample`, prefixed misses and in-app
navigation. Reuse that matrix rather than duplicating its router setup.

## External evidence and reproduction

All fresh release/capture artifacts are under:
`/home/ubuntu/repos/seo-audit-artifacts/i18n/pr2/`.

- `main-source/`: detached clean source at the exact main SHA.
- `main-build/local-6cbe6179978f5fd6ae8996bdd0bb872cbdd807ee{,.tgz,.tgz.sha256}`:
  independently built main release; hashes also retained in the fixture.
- `main-fixture.json`: seed/media identity and isolated DB capture provenance.
- `main-control-a/`, `main-control-b/`, `main-error-control/`: three independent
  browser captures of all ten route types at 412×823 and 1440×1000; 30 states
  each, including screenshots, body DOM, raw/client head, responses, requests,
  classes, geometry and readiness.
- `main-control-validated-comparison/`: unchanged PR 1 comparator result,
  **30 cases / zero changed pixels**, with matching head/response/DOM/classes
  and geometry.

The initial two-control comparison intentionally remains at
`main-control-comparison/`: its only differences were the pre-existing home
duplicate-view-transition-name/aborted-transition error pair. A third fresh
pinned-main capture independently reproduced those errors; the normal
`baselineErrorsDir` mechanism then accepted them. No matcher was changed,
error suppressed or original capture overwritten. This is not a claim of an
error-free main application or exhaustive animation-frame equivalence.

`capture-baseline.mjs` records source/release/seed/media/font/browser identity
and refuses to overwrite the golden file or capture manifests. It imports
the **pinned source's** existing visual tool. Its required environment is:

```sh
PR2_MAIN_SOURCE=/path/to/clean-detached-6cbe617-worktree
PR2_MAIN_ARTIFACT=/path/to/pinned-main-release-directory
PR2_EVIDENCE=/path/to/new-persistent-evidence-directory
PR2_FONT_MANIFEST=/path/to/archived-font-capture/manifest.json
```

With dependencies installed and the main release built, export those four
variables and run `node tests/fixtures/i18n-seo/capture-baseline.mjs` **only in
a disposable fixture-generation checkout without the golden file**. It runs
three captures and an exact comparison before writing the fixture. The one-off
`PR2_RESUME_CAPTURE=1 PR2_CAPTURE_PORT=36231` continued the first two immutable
captures above when adding the independent error control; it validates their
source, URL, seed and media identities before reuse. It never refreshes them.

To reproduce supplemental headers in a disposable fixture-generation checkout
without `vi-headers.json`, export `PR2_MAIN_SOURCE` and `PR2_MAIN_ARTIFACT` as
above and run `node tests/fixtures/i18n-seo/capture-headers.mjs`. It validates
the clean main SHA, release identity, shell, snapshot and original response
bodies, uses an isolated DB and refuses to overwrite the supplemental fixture.

Task 1 RED/GREEN and supplementary test logs are retained alongside the
captures (`task-1-*.log`). Required checks:

```sh
npx vitest run --config vitest.admin.config.ts tests/admin/i18n-seo-invariants.test.tsx
node backend/node_modules/typescript/bin/tsc -p backend/tsconfig.build.json && node --test backend/test/seo-locale-baseline.test.mjs
```

Supplementary coverage: the existing frontend root/head/parity tests and
backend head/HTTP tests; the new test also runs with
`SITE_DIR=tests/fixtures/site-blank`. No production code, EN copy, publication
gate, migration, ops or CI changes belong to Task 1.
