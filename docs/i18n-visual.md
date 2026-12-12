# Vietnamese output baseline

## PR 3 identity contract

The separate [PR3 frozen baseline and exact selector/publication contract](../tests/fixtures/i18n-translations/README.md)
pins merged main `35158f9`. Use `--approved-pr3 true` for its opt-in capture and
comparison; the PR2 mode and fixtures below are unchanged. Task 1 establishes
the contract only: it does not enable the switcher or publish English.

Task 11 enables deliberate switching; Task 11a enables BiBi's client-only first-visit
detection; Task 12 publishes eligible English pages through `indexableLocales`.
Automatic replacement requires a successful preference write/read-back; blocked
storage stays on the default-locale page, so reloading cannot override explicit
VI. The broad automation matcher intentionally favors staying put (for example
Cubot phone names and human Zalo in-app browsers can match). Client visitor
tracking mounts only once, on the final page. Server access logs still contain
both document requests after replacement, with an internal same-origin referrer
on the localized request; do not interpret those raw hits as two client visits.
Final PR3 comparisons use `--pr3-publication published`. Visual control and candidate contexts
must pin `locale: "vi-VN"` (the harness already does so); captures now record
`localeProvenance` (browser locale and fresh-context preference) outside the
immutable `environment` object. Its equality check remains strict. Do not simulate a human English
browser in the VI baseline harness or change its storage midway through a capture.
Only the isolated i18n E2E human-visit fixtures override `navigator.webdriver`.

`capture --locale en` explicitly selects a configured locale, prefixes the same
ten routes (including readiness-gated blog pages), and uses site-owned dictionary
labels for menu/search/gallery interactions. Omitting it preserves the default
VI route/state matrix. `localeProvenance.routeLocale` records this selection;
the browser stays `vi-VN` in a fresh context. English capture is layout evidence,
not a VI pixel comparison or approval of blog translation/publication.

The current owner-approved transport declaration is `docs/i18n-transport-assets.json`.
Pass `compare --approved-pr3 true --pr3-publication published
--transport-declaration docs/i18n-transport-assets.json` along with the original
capture/identity/error-control arguments. Its canonical digest is pinned in the
comparator: it authorizes only the observed original-main and `5dc693f046fa3659a703e5a58d547403324a4520` producer
pair, not future builds. Both release and Vite manifests, source SHAs and every
referenced producer file are verified before comparison. Full raw transport-tag
sequences (after exact origin-to-path replacement only) must match each declared
state, preserving order, attributes, names, hashes and duplicates. Missing/extra
tags, unrelated renames, altered attributes/order or producer bytes fail closed.
Metadata nodes, publication clusters, response, DOM, geometry, pixel and selector
rules are unchanged. Do not regenerate this declaration to bless another build;
any new producer pair requires explicit review and approval.

## Bilingual journal acceptance (content plan Tasks 1–10)

The numbered PR3 milestones above are historical, not the current content-plan
task numbers. Eligible posts now render EN at `/en/blog/<slug>` with EN canonical,
Article language and reciprocal VI/EN/x-default head and sitemap alternates.
Readiness requires meaningful raw EN title/body; fallback-filled text never qualifies.
`seo.indexableLocales` still gates discovery. `/en/blog` and its paginated heads are
eligible once any live/published post is ready. An unready article keeps VI content,
VI canonical and noindex at its EN mirror, with no EN alternate or sitemap entry.
Lists include it with "In Vietnamese"; category names remain route-locale chrome.
`html[lang]` follows the route; only VI fallback cards and the complete fallback
article wrapper under `/en` need explicit `lang="vi"`. Matching languages inherit.
Internal article links preserve the active route locale, even to fallback articles.

Client-only first visits use exact-post readiness or global list readiness before
redirecting a non-VI browser. Existing preference, bot/admin exclusion, storage
write/read-back and timeout rules remain authoritative. Direct prefixed arrivals
are preference-neutral. Unavailable lookups stay VI; a session-negative result
requires a fresh session to retry. Explicit switching is not automatic detection.

Run the manual cross-surface gate with `node scripts/check.mjs e2e i18n`:
authenticated EN save → public list/detail/head → sitemap/detection, legacy API
fallback, and explicit EN clear → fallback/noindex and sitemap expiry. The blank
artifact must have an empty generated translation payload, an isolated empty DB,
no brand copy, no EN resource requests/redirect or stored preference. Run
`node scripts/check.mjs blank-site` separately; no optional translation file becomes
required. Neither command substitutes for the immutable VI pixel/DOM gate.

**Content-plan Task 11 transport approval is producer-bound.** The owner reviewed
the 27-row transport reapproval list relative to the previously approved `a300ab5`
producer and approved the packaged `eb9142769c2715f627f4dae205f7be745198e624`
producer, release manifest SHA-256 `f7dde8dcceaa14d30277b477b351c1eb75e45039d7a080c837611fa8f18d58ac`
and Vite manifest SHA-256 `8b506684f6386565af69ddf1774d4456d5d2ee74dd3e29440fda4294cb859df8`.
The reapproval changes only exact JS filename/file-hash bindings: no tag additions
or removals, non-filename attribute changes, reordering or stylesheet changes;
common files remain byte-identical.
The approval commit does not rebuild or replace that producer. Future source/build
pairs require fresh explicit approval; keep all negative
mutation tests. Do not edit frozen VI DOM/PNG/geometry fixtures or relax comparators.
The translation table is informational, not a merge gate: Minh delegated merge
authority on 2026-12-03 21:32 (“tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi”).
This is not a claim of copy review or deployment approval; ask Minh before deploying.
Functional or visual evidence does not replace that confirmation.

## Homepage Hero Task 14 transport reapproval

**Historical approval for 5041c86.** The explicit PR #31 reapproval below is
the current producer binding; this section preserves the original decision.

Under Minh's delegated authority, the owner explicitly approved the intentional
hero home-route transport changes after the control-clearance and center media
reservation fixes. This supersedes the historical content Task 11 producer pair
above, not its strict comparison rules. The clean, frozen producer is
`5041c86ea5107f09182d9f7f62a62f595f3db822`:

- Release manifest SHA-256: `33fcd353a8b49032ee7e05d37072febd0f0cc94f4d84f1d62d91654ada8b77ff`.
- Vite manifest SHA-256: `9d9d156bcd26836fc594f2e9a3678e3dd1dfa80fd426b9c0ea385a7b18fd68e8`.
- Canonical declaration digest: `73726dcb28a0fba6a4224a2fde46c2c02856251b407e83197a4e473c2229a5a9`.
- Exact producer inventory: 74 referenced files, with per-file hashes and all 62
  ordered head/client-head arrays across the 31 captured states.

The five additional tags, where observed, are explicitly covered:

```html
<link rel="modulepreload" as="script" crossorigin="" href="/assets/use-site-translation-Css9qIZt.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/hero-content-D2xDYEHv.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/hero-links-ASKhIK6i.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/motion-Bw4oo7VW.js">
<link rel="modulepreload" as="script" crossorigin="" href="/assets/registry-ifzGF7q0.js">
```

The approval also covers the observed JS and stylesheet filename/byte bindings.
Removing only these five authorized logical tags from the new sequences leaves
the prior ordered logical sequences unchanged: no other attribute, order or
transport-shape changes are approved. All 31 DOM/decoded-pixel/geometry triples
are identical to the approved PR #30 producer; the 3,641 original-baseline pixels
are exactly the previously approved differences. Semantic heads are unchanged.

Evidence is retained under `/home/ubuntu/repos/hero-slider-evidence/final-owner/`,
including `receipt.json`, `transport-review/observations.json` and the unchanged
clean package. The official approved comparison is retained separately under
`/home/ubuntu/repos/hero-slider-evidence/final-owner-approved/` and documented in
[the final report](superpowers/reports/2026-12-06-hero-final.md).

Only the exact declaration and its pinned digest change. Frozen fixtures and all
comparator rules remain untouched; preserve the negative mutation tests. Do not
rebuild or replace this producer in the approval/report commit. Hero chunks stay
eager/modulepreloaded. Future producers still require fresh explicit approval.
This is neither performance calibration acceptance nor deployment approval.

## PR #31 review-fix transport reapproval (dee8efa)

Under Minh's delegated authority, the explicit PR #31 reapproval supersedes only
the candidate producer binding above. The frozen producer remains
`dee8efa545366e9d4c0d7930335c61f4c74b11c5`; the ledger/docs delivery commit
does not rebuild or replace it.

- Release manifest SHA-256: `383751199b97215e5f78ffbb954ba67ac7fca3d5e795cd5d6a395e4dae543ab1`.
- Vite manifest SHA-256: `e53545634f1f457dfd7a74d987d85be24c61ed1023738072666361bf34e9f378`.
- Canonical declaration digest: `e8cecdf8734bff0d730a26b20a1a57b60d57fc62bfcc1a9b071658e083117a5c`.
- Original baseline binding and all baseline arrays are unchanged.
- All 74 referenced candidate files and all 62 exact ordered arrays are pinned.
- All 31 DOM snapshots, decoded screenshots and geometry arrays match
  `5041c86` exactly; all 62 semantic heads also match. The 3,641 frozen-baseline
  pixel differences remain the previously approved pixels.

### Exact tag differences from 5041c86

Every one of the 31 client heads replaces this transport-array index 33 tag:
```html
<link rel="modulepreload" as="script" crossorigin="" href="/assets/hero-content-D2xDYEHv.js">
```
with:
```html
<link rel="modulepreload" as="script" crossorigin="" href="/assets/contracts-ChAAO-C2.js">
```

This bundler split accompanies the shared backend/public 10,000-character
description limit introduced by the review fixes. Minh's delegated reapproval
explicitly covers this observed logical preload replacement and the 27 JS
filename/byte rebindings below. Each head retains its tag count (home client
heads remain 54). All other logical transport order and attributes are unchanged;
there are no stylesheet changes or additional logical additions/removals. Hero
code remains eager/modulepreloaded; no lazy-loading change is included.

| Logical module | 5041c86 filename | dee8efa filename |
| --- | --- | --- |
| `_-_locale_.about.js` | `_-_locale_.about-DGZ6v-KG.js` | `_-_locale_.about-BDwmPZgu.js` |
| `_-_locale_.blog._slug.js` | `_-_locale_.blog._slug-BeLtDyzL.js` | `_-_locale_.blog._slug-C_zdUIfb.js` |
| `_-_locale_.blog.index.js` | `_-_locale_.blog.index-CaaCbYN9.js` | `_-_locale_.blog.index-CE3KL6tS.js` |
| `_-_locale_.collections._slug.js` | `_-_locale_.collections._slug-3hKAtQlx.js` | `_-_locale_.collections._slug-DBXBLK5c.js` |
| `_-_locale_.collections.index.js` | `_-_locale_.collections.index-U7n0VuCk.js` | `_-_locale_.collections.index-CMDwjLYD.js` |
| `_-_locale_.contact.js` | `_-_locale_.contact-nBW9h66A.js` | `_-_locale_.contact-BWDUx2c1.js` |
| `_-_locale_.index.js` | `_-_locale_.index-B7t6hHkr.js` | `_-_locale_.index-Cb7VPTu8.js` |
| `_-_locale_.js` | `_-_locale_-C3lwXEUH.js` | `_-_locale_-CsF2K5ga.js` |
| `_-_locale_.products._slug.js` | `_-_locale_.products._slug-DaUku4y5.js` | `_-_locale_.products._slug-CbfzOgv8.js` |
| `_-_locale_.products.index.js` | `_-_locale_.products.index-DkpQGbLc.js` | `_-_locale_.products.index-BaKIw7c3.js` |
| `catalogue-card.js` | `catalogue-card-BARzLiqn.js` | `catalogue-card-CxzW-blK.js` |
| `catalogue-taxonomy.js` | `catalogue-taxonomy-Co4FLbJ9.js` | `catalogue-taxonomy-B3-ToiYd.js` |
| `contact-cta.js` | `contact-cta-CcvqX2sR.js` | `contact-cta-BHEZWqst.js` |
| `contracts.js` | — | `contracts-ChAAO-C2.js` |
| `cpanel.js` | `cpanel-YvyvQ4w0.js` | `cpanel-CHQNxXyq.js` |
| `fileRoute.js` | `fileRoute-Bczr6iON.js` | `fileRoute-CpRIE7om.js` |
| `hero-content.js` | `hero-content-D2xDYEHv.js` | — |
| `lazy-image.js` | `lazy-image-MK8Xqj46.js` | `lazy-image-C8bW5FOD.js` |
| `lazyRouteComponent.js` | `lazyRouteComponent-BIXHWhO-.js` | `lazyRouteComponent-_DmDn_N8.js` |
| `link.js` | `link-CHquu2V1.js` | `link-D73VpMS_.js` |
| `page-shell.js` | `page-shell-CHJPhpxW.js` | `page-shell-DT2UHxgx.js` |
| `registry.js` | `registry-ifzGF7q0.js` | `registry-OJ86cXST.js` |
| `router.js` | `router-DiTKnW0T.js` | `router-B7y7slYC.js` |
| `seo.js` | `seo-CoGVSS53.js` | `seo-Os7NSiF8.js` |
| `site-footer.js` | `site-footer-CxXc53hg.js` | `site-footer-lCKavTDU.js` |
| `useMatch.js` | `useMatch-C-GFFkbZ.js` | `useMatch-D0J_Qoti.js` |
| `useNavigate.js` | `useNavigate-B7F2ioUv.js` | `useNavigate-DOt0OGI4.js` |
| `useParams.js` | `useParams-BFxcWceP.js` | `useParams-Aqf6XHKm.js` |
| `useSearch.js` | `useSearch-CXPqrxUG.js` | `useSearch-BOJ3dGcp.js` |

The complete old/new raw tags, per-case comparisons, semantic hashes and strict
DOM/pixel/geometry receipts are retained in
`/home/ubuntu/repos/hero-slider-evidence/review31-transport-approval/observations.json`.
The declaration records every exact candidate file hash, not just these names.

The unchanged official command is:
```sh
node scripts/hero-evidence.mjs compare-vi \
  --candidate /home/ubuntu/repos/hero-slider-evidence/review31-head-vi \
  --out /home/ubuntu/repos/hero-slider-evidence/review31-head-vi-approved
```
It printed:
```text
VI_PIXEL_DOM_GATE MATCH
REVIEW31_APPROVED_OFFICIAL_VI_EXIT=0
```

The no-data capture/package remain at `review31-head-vi/` and
`.releases/local-dee8efa545366e9d4c0d7930335c61f4c74b11c5/`; the approved
comparison is separate from the retained pre-approval failure. Only the ledger,
this documentation, the final report and one approval-digest literal in
`scripts/i18n-visual.mjs` change. Comparator algorithms, frozen fixtures,
negative mutation tests and performance guards are untouched. Future producers
still need explicit review and approval; this grants no deployment approval.

## PR 2 final acceptance

Capture fresh main and candidate runs for all ten `SEO_ROUTES`, both 412×823 and
1440×1000 and all 30 established states. Use the original archived font manifest,
the fixed clock below, unchanged seed input and an independent pinned main run
for the existing exact home transition-error pair. Do not suppress errors,
timers, motion, images, classes or readiness checks. Keep raw screenshots,
response/head/client-head/DOM bytes, asset identities and manifests outside git.

The comparator remains strict by default. `compare --approved-vi-head true`
requires the frozen Task 1 main SHA and reuses its page-level upgrade function.
Each raw head/response must match either the entire old VI head or the complete
approved `og:locale=vi_VN` / page-level `inLanguage=vi` upgrade. Mixed documents,
Organization/Product/BreadcrumbList language changes, new robots/canonical/
title/description/alternate nodes and every other body/DOM/pixel change still fail.
The approved inline exception applies that same append-only language upgrade
to the contiguous route-head JSON-LD script prefix immediately inside the exact
`<div id="root">` opening. Each script must have only the original
`type="application/ld+json"` attribute. Placement, count, order, attributes,
serialization and all remaining DOM bytes stay literal; nested, later or
attributed scripts do not qualify. The entire prefix must be old or fully
upgraded, never mixed. Organization/Product/BreadcrumbList remain unchanged.
The PR2 withheld control has no EN alternates. Published PR3 candidates require
the separate exact publication delta mode, not this PR2-only mode. This mode
is recorded in `comparison.json`; it does not rewrite the archived evidence.
Retain the existing narrowly declared asset identities/removals separately;
do not turn them into a head/schema-byte exception.

Task 3 added only empty `seoTitleEn`/`seoDescriptionEn` seed defaults. For a
shared immutable DB fixture, both `fixture` commands may explicitly use
`--seed-input /absolute/main-artifact/backend/content-seed.json`. Seed both
isolated databases from exactly that input. The command rejects any other seed
difference, preserves each packaged `artifactSeedSha256`, and records the
actual input path/hash and `seedCompatibility`. This is not permission to edit
content, stock, images or provenance, nor to relabel a PR 1 artifact as PR 2.

For PR3 only, `fixture --approved-pr3 true` accepts English seed edits when both
the shared input and packaged seed retain the frozen non-English projection hash
`a43c9820bd0f17a0ed45983b74d48020573a1ca958c7f9486141d9f8d496ea7a`.
Only the eight declared product EN fields and `translations.en` on types/collections
are omitted from that projection. All other fields, array order and unknown keys
remain protected, including unknown keys ending in `En`. Both projection hashes,
both complete seed hashes and `seedCompatibility: "pr3-en-only"` are recorded.
Use the exact frozen shared seed for the VI DB and its fixture identity. This
does not change the immutable environment, pixel, DOM, head or selector rules.

Before approval retain a receipt binding clean source HEAD, packaged manifest
and file hashes, migration checksums, production and test publication configs,
route/viewport/state list, comparator manifest/hash and screenshot hashes. Run
`npm run check`, `node scripts/check.mjs blank-site`, and the explicit manual
`node scripts/check.mjs e2e i18n`. The latter also builds test-only EN-published
fixtures; a readable screenshot of those heads/XML is evidence of mechanics,
not owner-approved translations, indexing, UI switch activation or deployment.

Use a clean committed source worktree, its packaged release, and a loopback-only isolated SEO server (see `tests/e2e/helpers/seo-server.mjs`). Seed the isolated DB from that release's `backend/content-seed.json`, use its frontend/media and SEO snapshot, and set the fixture clock to `2026-11-29T12:00:00.000Z`. Never point the fixture at production. The generated identity hashes the seed input, not arbitrary live database contents; an edited database is not the same fixture.

Generate provenance before capture; no hand-written manifest is needed:

```sh
node scripts/i18n-visual.mjs fixture --artifact /absolute/packaged-release --source-root /absolute/clean-source --out /persistent/fixture.json
node scripts/i18n-visual.mjs capture --base-url http://127.0.0.1:PORT --out /persistent/baseline --source-root /absolute/clean-source --fixture-manifest /persistent/fixture.json --font-manifest /persistent/original-baseline/manifest.json
node scripts/i18n-visual.mjs compare --baseline /persistent/baseline --candidate /persistent/candidate --out /persistent/comparison --replacements /persistent/identities.json --baseline-errors /persistent/independent-main
```

`--source-root` defaults to the current directory. Artifact source SHA must match its clean source root. `fixture` derives seed/media hashes and the source SHA from the packaged artifact and writes the requested file. Keep it with the raw capture. Only the exact legacy home transition-error pair may use `--baseline-errors`; that capture must be independent and pinned to the baseline's SHA and environment.

Media identity preserves the original baseline's sorted `(relativePath, sha256)` entries for `avif|webp|jpg|png|svg|woff|woff2` files. Do not change this extension selection for a candidate alone; expanding it requires a new baseline/control pair.

Bundled head assets must start at `/assets/`, not another origin or a nested prefix. Full tag text (including inline script content and every attribute) is compared after replacing only an unambiguous eight-character Vite filename hash with `BUILDHASH`. Hashes containing hyphens remain literal: without a bundle naming manifest, a suffix such as `-y-123456` cannot safely be distinguished from part of the basename. This conservative rule can require an explicit removal/addition declaration for a renamed hash, but cannot merge unrelated basenames. New asset tags are retained in the manifest. A missing or changed old tag fails unless its exact normalized tag is explicitly listed in a JSON array supplied with `--asset-removals FILE`; retain that declaration with the evidence. Never declare a stylesheet removal merely to hide changed attributes.

Vite's dynamic `modulepreload as="script"` links follow the same full-tag rule. To classify their absolute same-origin URLs as bundled assets, enumerate each complete URL → unchanged `/assets/...` pathname in the relevant side's identity file: `--replacements FILE` for baseline, `--candidate-replacements FILE` for candidate. The comparator verifies every entry against that capture's `baseUrl`, rejects nested paths, query/fragment/credential additions and path changes, and retains both identity maps. It never strips an origin implicitly. Replacements apply only to the `src`/`href` value of valid bundled asset nodes, not other attributes, metadata, favicons, inline script content or response/body text. Unknown/foreign origins, `as="style"`, extra attributes and undeclared removed tags remain failures.

Both replacement JSON files accept only complete capture-origin HTTP(S) asset URLs mapped to their exact unchanged `/assets/*.js|css` pathname. Every other entry is rejected, including filename renames, relative paths, image URLs, foreign origins and release identifiers. The eight-character Vite filename hash is handled only inside valid asset nodes. A renamed bundle basename requires an explicit retained removal/addition declaration, not an identity rewrite. Non-asset metadata and all response/body text remain literal.

Bundled `/assets/*.js` module scripts and modulepreload links, and `/assets/*.css` stylesheet links, are declared transport nodes: adding i18next chunks is allowed. `head-assets.json` and `comparison.json` retain normalized old/new tags plus additions/removals separately. All other head nodes are compared exactly as an order-insensitive collection, including their internal text/attributes. Formatting-only whitespace between head nodes is excluded; title/description/JSON-LD, external font stylesheets, preloads, canonicals and rendered DOM are not exempt. Response bodies remain literal. Client heads are compared when captured.

Captures retain original bytes, screenshots and errors. A self-comparison is a harness sanity check, not cross-render determinism or feature parity. Finite CSS effects settle naturally; infinite motion and application timers are not disabled.

Head parsing fails closed if HTML parser repair puts any supplied head content into the body (for example stray prose or a `<p>` followed by a script). Such content is never silently dropped from comparison. The old general-purpose string identity replacement API has been removed; all comparison identity entries use the strict asset-source policy above.

## Repeatable font and origin inputs

Screenshots use a screenshot-only `caret-color: transparent` stylesheet to omit only the native blinking insertion cursor. It follows browser wall-clock blinking even with the application clock paused. The pinned-font independent run exposed this separately: 36 pixels at x=88, y=28–63 in the mobile search input, with identical DOM. The original baseline's caret was already absent. Playwright's `caret: "hide"` was rejected because it leaves empty inline style attributes on inputs; the screenshot-only stylesheet leaves the DOM byte-identical. Application animations remain `allow`, and focus, DOM, styles, timers and effect settlement are unchanged.

`--font-manifest` is required. Supply the original baseline capture's manifest and keep its adjacent `resources/` directory. The capture replays its successful cross-origin stylesheet/font responses, verifying each content-addressed body before starting Chromium. Missing requests abort and are retained as resource errors; there is no live-font fallback. Local application CSS and assets are never replayed. The capture retains the source manifest path and a sorted URL/body-hash identity in `fontFixture`; response bytes are archived again normally. This pins test inputs, not application rendering, timers, CSS or screenshots.

The unchanged main build initially differed in four states because the same Google Fonts stylesheet URL intermittently returned two different CSS/font variants. `document.fonts.ready` cannot make different font bytes equivalent. Replaying only those two archived variants reproduced each original screenshot exactly:

| Route / viewport                                         | Changed pixels | Region                                   |
| -------------------------------------------------------- | -------------: | ---------------------------------------- |
| `/products/notebooks`, 1440×1000                         |            310 | Header text, eyebrow, card labels        |
| `/collections`, 412×823                                  |            130 | Header text and eyebrow                  |
| `/blog/5-thoi-quen-viet-tay-de-song-cham-hon`, 1440×1000 |           1556 | Header, article heading and small labels |
| `/about`, 412×823                                        |            151 | Header and small section labels          |

The original baseline used only the `ef8c7197…` stylesheet and is preserved. The independent control also archived `c10fda68…`, using different font URLs and bytes. Extra frames and 100 ms of virtual time did not change the pixels. Two more live same-build captures reproduced 371 differing pixels in two states; the changing route set reflects the changing external response, not a deterministic application difference. Evidence is under `/home/ubuntu/repos/seo-audit-artifacts/i18n/pr1/` in `diagnostic-diffs/`, `diagnostic-crops/`, `same-build-font-counterfactual/` and `same-build-repro-comparison/`.

Independent loopback servers may use different ports. Enumerate each side's **complete observed asset URL** to its unchanged pathname (for example `http://127.0.0.1:45679/assets/lazy-12345678.js` → `/assets/lazy-12345678.js`) using that side's identity file. Retain the JSON; only a valid bundled node's source attribute can use it. Mapping one origin directly to another is rejected. Do not normalize an entire origin, turn foreign-origin tags into bundled `/assets/` tags, or rewrite DOM/routes. Same-origin capture on a fixed port is another valid option.

## Classic homepage transport reapproval (a71434e)

Minh explicitly authorized this producer-bound reapproval under full delegated
authority (“Duyệt, toàn quyền tới khi deploy”). It supersedes the candidate
binding for `dee8efa`, not the frozen baseline or comparison rules.
The implementation producer remains
`a71434ec3f78641f52142f47e9b87fa468d7e604`; the ledger/docs delivery commit
does not rebuild or replace that producer.

- Release manifest SHA-256: `b2efd69953613b1df33488043b9e4214610f9fc1882ff24b6da8bf2bb946bc64`.
- Vite manifest SHA-256: `7a0b44086f62c3e8e47f1be76c9cbe3e0a40c71cda74b7596c5bf04dfbf8f9d6`.
- Canonical declaration digest: `c04d0e9ac5ec889874531e8d3da4aef65c313f69789e7d3fee1bcf8a02664670`.
- All 75 referenced candidate files and 62 exact ordered transport arrays are pinned.
- The original baseline binding and every baseline array remain unchanged.
- All 31 DOM snapshots, decoded screenshots and geometry arrays match the
  approved `dee8efa` capture exactly; all 62 semantic heads also match.
- The 3,641 raw frozen-baseline pixel differences remain exclusively the
  previously approved English-selector variant. No new pixel exception exists.

### Exact transport differences from dee8efa

Every server head retains 14 transport tags. Every client head adds exactly one
site-owned brand-mark preload:

```html
<link rel="modulepreload" as="script" crossorigin="" href="/assets/brand-logo-BHP6qDAg.js">
```

The extraction keeps brand-specific markup in `site/`; it does not lazy-load
the hero. Client counts are 54→55 (11 states), 55→56 (6), 56→57 (8), 51→52 (2),
50→51 (2), and 49→50 (2). There are no logical removals or attribute changes.
The ordered arrays also explicitly approve these observed bundler reorderings
(indices below are zero-based after excluding the new brand-mark tag):

- Nine homepage states swap `responsive-image-data.js` and `registry.js`
  at indices 51/52.
- Both blog-detail states move `rich-content-readiness.js` from index 45 to
  index 40, shifting `lazy-image.js`, `responsive-image-data.js`,
  `chevron-right.js`, `dist.js`, and `clsx.js` one position later.
- The other 20 client sequences and all server sequences keep logical order.

The following 32 JS/CSS filename or byte bindings also change. Exact
file SHA-256 values and complete ordered raw tags are retained in the declaration
and in `transport-approval/observations.json` under the evidence directory.

| Logical output | dee8efa filename | a71434e filename |
| --- | --- | --- |
| `_-_locale_.js` | `_-_locale_-CsF2K5ga.js` | `_-_locale_-dUOsboJ-.js` |
| `_-_locale_.about.js` | `_-_locale_.about-BDwmPZgu.js` | `_-_locale_.about-BqFlhkRf.js` |
| `_-_locale_.blog._slug.js` | `_-_locale_.blog._slug-C_zdUIfb.js` | `_-_locale_.blog._slug-D8jTYowo.js` |
| `_-_locale_.blog.index.js` | `_-_locale_.blog.index-CE3KL6tS.js` | `_-_locale_.blog.index-DxUPRQfA.js` |
| `_-_locale_.collections._slug.js` | `_-_locale_.collections._slug-DBXBLK5c.js` | `_-_locale_.collections._slug-BJFAHCOW.js` |
| `_-_locale_.collections.index.js` | `_-_locale_.collections.index-CMDwjLYD.js` | `_-_locale_.collections.index-D3Hb4cAs.js` |
| `_-_locale_.contact.js` | `_-_locale_.contact-BWDUx2c1.js` | `_-_locale_.contact-Doi52UHx.js` |
| `_-_locale_.index.js` | `_-_locale_.index-Cb7VPTu8.js` | `_-_locale_.index-D94KBiAC.js` |
| `_-_locale_.products._slug.js` | `_-_locale_.products._slug-CbfzOgv8.js` | `_-_locale_.products._slug-B0caqeE_.js` |
| `_-_locale_.products.index.js` | `_-_locale_.products.index-BaKIw7c3.js` | `_-_locale_.products.index-C0HkQ0aj.js` |
| `_responsive-manifest_scope_collection_3Aexplore-vietnam.js` | `_responsive-manifest_scope_collection_3Aexplore-vietnam-BrdC2DDn.js` | `_responsive-manifest_scope_collection_3Aexplore-vietnam-Dpeu46Bp.js` |
| `catalogue-card.js` | `catalogue-card-CxzW-blK.js` | `catalogue-card-CbF405bN.js` |
| `catalogue-taxonomy.js` | `catalogue-taxonomy-B3-ToiYd.js` | `catalogue-taxonomy-CKDT9vK7.js` |
| `contact-cta.js` | `contact-cta-BHEZWqst.js` | `contact-cta-EwY1ZOIy.js` |
| `contracts.js` | `contracts-ChAAO-C2.js` | `contracts-B1-FZmnJ.js` |
| `cpanel.js` | `cpanel-CHQNxXyq.js` | `cpanel-XD8izD7d.js` |
| `fileRoute.js` | `fileRoute-CpRIE7om.js` | `fileRoute-CVjurMR1.js` |
| `lazy-image.js` | `lazy-image-C8bW5FOD.js` | `lazy-image-B15j889x.js` |
| `lazyRouteComponent.js` | `lazyRouteComponent-_DmDn_N8.js` | `lazyRouteComponent-DT80hN0j.js` |
| `link.js` | `link-D73VpMS_.js` | `link-C9YeDK2g.js` |
| `page-shell.js` | `page-shell-DT2UHxgx.js` | `page-shell-AbDIsBTp.js` |
| `registry.js` | `registry-OJ86cXST.js` | `registry-ChMecwPJ.js` |
| `responsive-image.js` | `responsive-image-CdiIMFKf.js` | `responsive-image-DlYu_F07.js` |
| `responsive-image-data.js` | `responsive-image-data-CvHUIOnU.js` | `responsive-image-data-DnKpeDDc.js` |
| `responsive-manifest.js` | `responsive-manifest-CerijuWA.js` | `responsive-manifest-bQxAGF_N.js` |
| `router.js` | `router-B7y7slYC.js` | `router-C92QderB.js` |
| `seo.js` | `seo-Os7NSiF8.js` | `seo-BCB0et_s.js` |
| `site-footer.js` | `site-footer-lCKavTDU.js` | `site-footer-DWMrMgZK.js` |
| `useMatch.js` | `useMatch-D0J_Qoti.js` | `useMatch-7zF9LpyV.js` |
| `useNavigate.js` | `useNavigate-DOt0OGI4.js` | `useNavigate-D4VWc0SV.js` |
| `useParams.js` | `useParams-Aqf6XHKm.js` | `useParams-C38YDruU.js` |
| `useSearch.js` | `useSearch-BOJ3dGcp.js` | `useSearch-Bs-224CE.js` |

With all five seeded slides active, supplemental comparisons against the actual
`9ff7174` legacy release at 1920/768/390 have zero changed pixels, exact DOM and
geometry, and equal semantic heads in VI and EN. Their raw strict comparison
also records the transport changes and the identical existing duplicate
view-transition error pair on both sides; neither was silently exempted.
The official frozen gate retains its original independent error control.

Evidence: `/home/ubuntu/repos/classic-hero-evidence/acceptance-a71434e/`, including
`receipt.json`, `official-vi-capture/`, and `transport-approval/observations.json`.
The unchanged official command is:

```sh
node scripts/hero-evidence.mjs compare-vi \
  --candidate /home/ubuntu/repos/classic-hero-evidence/acceptance-a71434e \
  --out /home/ubuntu/repos/classic-hero-evidence/acceptance-a71434e/official-vi-approved
```

It printed:

```text
VI_PIXEL_DOM_GATE MATCH
```

The implementation's `npm run check` passed, including blank-site; the hero E2E
suite passed 2/2, including admin layout/settings propagation and disabling all
five slides to restore legacy fallback. Actual pre-classic rollback returned
legacy VI/EN homepages with HTTP 200 and left all rows unchanged. This approval
is local visual/transport acceptance, not a claim of CI or deployment completion.
Future producer pairs still require fresh explicit approval.

## PR #34 review-fix transport reapproval (5dc693f)

Minh's explicit final-producer authority also covers this reapproval after the
five review fixes. The frozen implementation producer is now
`5dc693f046fa3659a703e5a58d547403324a4520`; the ledger/docs delivery commit
does not rebuild or replace it. The original baseline and its exact arrays
remain unchanged.

- Release manifest SHA-256: `ddc2312e6624c6b77cfd630433c07bd064208d387632ed7505bbfc83028d4e77`.
- Vite manifest SHA-256: `83a35163015874574cdf6b9616f1b9acf0a4c62e69629689d0b6c548287fd1a5`.
- Canonical declaration digest: `75b37c9ee7fb8f4e4ef77bf3c8872a296f21518ee7647b16e4cfe9faedc1c4df`.
- All 75 candidate files and 62 exact ordered arrays are pinned.
- All 31 DOM snapshots, decoded screenshots and geometry arrays are identical
  to the approved `a71434e` capture; all 62 semantic heads match.
- All transport shapes, tag counts, attributes and logical orders are unchanged
  from `a71434e`. Only the 29 filename/byte bindings below change.
- The 3,641 raw frozen-baseline pixel differences are still only the previously
  approved selector variant; the comparator logic and pixel exceptions are unchanged.

| Logical output | a71434e filename | 5dc693f filename |
| --- | --- | --- |
| `_-_locale_.js` | `_-_locale_-dUOsboJ-.js` | `_-_locale_-Ddse8Qa2.js` |
| `_-_locale_.about.js` | `_-_locale_.about-BqFlhkRf.js` | `_-_locale_.about-DGzA-Ipj.js` |
| `_-_locale_.blog._slug.js` | `_-_locale_.blog._slug-D8jTYowo.js` | `_-_locale_.blog._slug-BpwvCub7.js` |
| `_-_locale_.blog.index.js` | `_-_locale_.blog.index-DxUPRQfA.js` | `_-_locale_.blog.index-gsEtKTlX.js` |
| `_-_locale_.collections._slug.js` | `_-_locale_.collections._slug-BJFAHCOW.js` | `_-_locale_.collections._slug-DbAVeL3Y.js` |
| `_-_locale_.collections.index.js` | `_-_locale_.collections.index-D3Hb4cAs.js` | `_-_locale_.collections.index-C97Xv-9h.js` |
| `_-_locale_.contact.js` | `_-_locale_.contact-Doi52UHx.js` | `_-_locale_.contact-wJJo4Go5.js` |
| `_-_locale_.index.js` | `_-_locale_.index-D94KBiAC.js` | `_-_locale_.index-cikTwllG.js` |
| `_-_locale_.products._slug.js` | `_-_locale_.products._slug-B0caqeE_.js` | `_-_locale_.products._slug-TXuMLxxe.js` |
| `_-_locale_.products.index.js` | `_-_locale_.products.index-C0HkQ0aj.js` | `_-_locale_.products.index-DyTH_rhd.js` |
| `catalogue-card.js` | `catalogue-card-CbF405bN.js` | `catalogue-card-DGtVi6Zg.js` |
| `catalogue-taxonomy.js` | `catalogue-taxonomy-CKDT9vK7.js` | `catalogue-taxonomy-Wj9whgGS.js` |
| `contact-cta.js` | `contact-cta-EwY1ZOIy.js` | `contact-cta-CQl_HMDL.js` |
| `cpanel.css` | `cpanel-Ca_aeO_6.css` | `cpanel-Dv805C2A.css` |
| `cpanel.js` | `cpanel-XD8izD7d.js` | `cpanel-bN7hKUgc.js` |
| `fileRoute.js` | `fileRoute-CVjurMR1.js` | `fileRoute-1H1W5k7E.js` |
| `lazy-image.js` | `lazy-image-B15j889x.js` | `lazy-image-B3Pb7eW1.js` |
| `lazyRouteComponent.js` | `lazyRouteComponent-DT80hN0j.js` | `lazyRouteComponent-C1wIcvU7.js` |
| `link.js` | `link-C9YeDK2g.js` | `link-IyAPMSA5.js` |
| `page-shell.js` | `page-shell-AbDIsBTp.js` | `page-shell-BgR_bEr4.js` |
| `registry.js` | `registry-ChMecwPJ.js` | `registry-CJyNF6HE.js` |
| `responsive-image.js` | `responsive-image-DlYu_F07.js` | `responsive-image-BE9Wkkqf.js` |
| `router.js` | `router-C92QderB.js` | `router-B4-W1cWn.js` |
| `seo.js` | `seo-BCB0et_s.js` | `seo-BFNDrQsi.js` |
| `site-footer.js` | `site-footer-DWMrMgZK.js` | `site-footer-BDsTDHlU.js` |
| `useMatch.js` | `useMatch-7zF9LpyV.js` | `useMatch-DQUYdET9.js` |
| `useNavigate.js` | `useNavigate-D4VWc0SV.js` | `useNavigate-DIXlyheC.js` |
| `useParams.js` | `useParams-C38YDruU.js` | `useParams-CFfxdeqJ.js` |
| `useSearch.js` | `useSearch-Bs-224CE.js` | `useSearch-DlmTNfxR.js` |

### Review fixes and checks

1. `4cb7096`: Classic alignment/effect selectors are disabled with a note
   explaining its original styling.
2. `5c104ff`, `cd24490`, `5dc693f`: arrows use centered dock-aware controls.
   Browser checks caught and corrected desktop image stacking and inherited
   sticky-bottom offset; real Next clicks now succeed without contact overlap
   at 1920/768/390.
3. `d4a30bb`: absent mobile art direction falls back to desktop, not tablet.
4. `0dc792e`: applying and previewing Classic preserve the saved interval;
   5500 remains only the missing-value default.
5. `df85e5c`: hover, focus-within and manual pause independently stop rotation.
   The keyboard pause/play affordance is materialized on keyboard navigation
   or carousel focus, remains visually hidden until focused, and works even
   without arrows/dots. The untouched default DOM therefore stays identical.

Local static checks passed, the admin suite passed 1505/1505, and the final hero
E2E suite passed 2/2. Added Classic tests passed 7/7 and settings tests 8/8.
A real-browser check additionally printed:

```text
CLASSIC_REVIEW_CONTROLS_OK arrow click/no dock overlap=1920/768/390; hover+keyboard pause/play verified
```

The official command on this producer printed:

```text
VI_PIXEL_DOM_GATE MATCH
```

Evidence: `/home/ubuntu/repos/classic-hero-evidence/review34-5dc693f/`, including
`receipt.json`, `official-vi-approved.log`,
`transport-approval/observations.json`, `arrows-{1920,768,390}.png` and
`keyboard-pause.png`. The supplemental VI/EN 1920/768/390 comparisons still have
zero changed pixels and exact DOM/geometry; raw strict results retain the known
transport differences and identical preexisting browser error pair.
CI status is reported separately on the delivery HEAD; this is not deployment
acceptance. Future producers still require explicit reapproval.

## Admin default-hero import transport reapproval

Minh explicitly authorized producer-bound reapproval for
`d3a5a5953f8942e40c326f5d75c5a742f02a2f4c` under the same full delegated
authority. This is the frozen implementation producer; the approval delivery
commit does not rebuild or replace its artifact. The original baseline and its
exact arrays remain unchanged.

- Release manifest SHA-256: `e09ee6216e6f37b7e9a2e244faaf2e35b8d56282982c3b984fae0d73759f3053`.
- Vite manifest SHA-256: `0f764351c3ba5f2ea99c733995cedee0aac6aa6d2d5ca200cb7a233ca5764622`.
- Canonical declaration digest: `cd1812598183972c977f79b5a3fa389fc7a1a901e95cd02b551dab49e4a52461`.
- All 75 candidate files and 62 exact ordered head arrays are pinned.
- All 31 DOM snapshots, decoded screenshots and geometry arrays are identical
  to the approved `5dc693f` capture; all 62 semantic heads match.
- The candidate capture has zero hero slides, exercising the unchanged legacy
  fallback. The separate hero E2E verifies importing into an empty saved block
  produces five active Classic slides and captures the button, dialog and list.
- All transport shapes, attributes, tag counts and logical orders are unchanged.
  Only the 26 filename/byte bindings below change.
- The 3,641 raw frozen-baseline pixel differences remain exclusively the
  previously approved selector variant. No comparator logic, DOM exception,
  pixel exception or frozen fixture changes accompany this approval.

| 5dc693f filename | d3a5a59 filename |
| --- | --- |
| `_-_locale_-Ddse8Qa2.js` | `_-_locale_-D31tgd0-.js` |
| `_-_locale_.about-DGzA-Ipj.js` | `_-_locale_.about-CJvAjhVx.js` |
| `_-_locale_.blog._slug-BpwvCub7.js` | `_-_locale_.blog._slug-C-ppQVKe.js` |
| `_-_locale_.blog.index-gsEtKTlX.js` | `_-_locale_.blog.index-De9zI8nc.js` |
| `_-_locale_.collections._slug-DbAVeL3Y.js` | `_-_locale_.collections._slug-CRiAt9dM.js` |
| `_-_locale_.collections.index-C97Xv-9h.js` | `_-_locale_.collections.index-GLhtVPJA.js` |
| `_-_locale_.contact-wJJo4Go5.js` | `_-_locale_.contact-DyNmPPJu.js` |
| `_-_locale_.index-cikTwllG.js` | `_-_locale_.index-BtlFHoRn.js` |
| `_-_locale_.products._slug-TXuMLxxe.js` | `_-_locale_.products._slug-C_XMahrb.js` |
| `_-_locale_.products.index-DyTH_rhd.js` | `_-_locale_.products.index-BGIuS9GN.js` |
| `catalogue-card-DGtVi6Zg.js` | `catalogue-card-CBxcEjv_.js` |
| `catalogue-taxonomy-Wj9whgGS.js` | `catalogue-taxonomy-CvDeorJn.js` |
| `contact-cta-CQl_HMDL.js` | `contact-cta-CCKtrP4p.js` |
| `cpanel-bN7hKUgc.js` | `cpanel-BxJD5oXj.js` |
| `fileRoute-1H1W5k7E.js` | `fileRoute-Rb-lY-ag.js` |
| `lazy-image-B3Pb7eW1.js` | `lazy-image-BdWfsEpu.js` |
| `lazyRouteComponent-C1wIcvU7.js` | `lazyRouteComponent-DJQ6jwsA.js` |
| `link-IyAPMSA5.js` | `link-B_Bau_jI.js` |
| `page-shell-BgR_bEr4.js` | `page-shell-BoohdO8_.js` |
| `router-B4-W1cWn.js` | `router-DB2F1Vwj.js` |
| `seo-BFNDrQsi.js` | `seo-Ndpp9RFn.js` |
| `site-footer-BDsTDHlU.js` | `site-footer-4P0tBHoC.js` |
| `useMatch-DQUYdET9.js` | `useMatch-CYyY3zea.js` |
| `useNavigate-DIXlyheC.js` | `useNavigate-BtU6Tmii.js` |
| `useParams-CFfxdeqJ.js` | `useParams-ZDtEhTEY.js` |
| `useSearch-DlmTNfxR.js` | `useSearch-CvdnqLat.js` |

The official gate reuses the retained capture and artifact:

```sh
node scripts/hero-evidence.mjs compare-vi \
  --candidate /home/ubuntu/repos/classic-hero-evidence/import \
  --out /home/ubuntu/repos/classic-hero-evidence/import/official-vi-approved
```

Evidence is retained in `/home/ubuntu/repos/classic-hero-evidence/import/`,
including `receipt.json`, `official-vi-approved.log`,
`previous-producer-comparison.log` and `transport-approval/observations.json`.
Only the exact transport bindings, approval-digest literal and this documentation
change in the approval commit. Future producers still require explicit reapproval.

## 2026-12-08 — homepage controls A visual contract

The owner explicitly approved at **2026-12-08 08:39 +07** applying controls style A
to all six hero layouts, including Classic, with intentional VI homepage visual
re-baselining. This is a new, homepage-only visual contract, not a replacement of
the original frozen baseline or an extension of transport-only authority.

`scripts/i18n-hero-controls.mjs` validates an exact approved DOM / screenshot /
geometry triple for **every frozen VI `/` case**, including all widths and states.
The contract pins the original triple as well as the approved triple. Its producer
must match the captured source SHA, packaged release manifest, Vite manifest and
all declared bundled file hashes. `scripts/i18n-visual.mjs` additionally pins the
complete declaration digest. Missing cases, extra cases, other routes, viewport
or state changes and another producer fail closed.

Only those exact homepage triples may bypass the older selector-only variant.
Whole-document hashes also reject homepage mutations outside the approved controls;
this is not a rectangular pixel mask or a general homepage exemption. All semantic
heads, response bodies, publication rules, readiness checks, known-error rules and
non-homepage DOM/pixel/geometry comparisons retain their existing strict behavior.
The original frozen fixture, selector expectations and baseline transport binding
remain unchanged. Exact candidate transport bindings are reviewed separately.

Implementation and tests are committed before building the frozen producer. Capture
from that producer with the original seed, font archive, fixed clock and independent
error control; retain raw files and receipt outside git. Review the homepage changes
and verify all non-homepage triples against the previously approved producer before
recording the new declaration. Supply its path as `homepageContract` in the evidence
receipt, then run the existing official command:

```sh
node scripts/hero-evidence.mjs compare-vi --candidate /persistent/controls-capture --out /persistent/controls-approved
```

Approval delivery changes only the declaration, transport ledger, digest literals
and this dated receipt documentation. Do not rebuild the frozen producer from that
delivery commit. Any later implementation change requires a new build, re-capture
and exact producer-bound approval. Regression tests cover producer/state/viewport
scope, frozen and approved triple mutations, and non-homepage single-pixel changes.

The separate static-render copy tests retain `site/tests/fixtures/vn-output.json`
unchanged. `site/tests/fixtures/hero-controls-a.json` declares only the new exact
homepage markup hash and the pause-control text node inserted after the existing
hero CTA. Headings, links, images, all old message values and both other pages
continue to use the original copy fixture literally.

Approved producer: `88676a27e0535995141bfd532fdaea7cf4fedaa9`.
The declaration is `docs/i18n-homepage-controls-a.json`, containing all nine
frozen VI homepage states at 412×823 and 1440×1000. Its digest is
`5e065263b69e4a2af2dac04c2c66de7ec63c7dd62e9d027e15ea06ba7c553233`.
The corresponding transport declaration digest is
`49d5b70b8a963cd23c818698943eb0600bfb0a51eee1cc0a84ea24175b17e7bf`.

Evidence is retained in `/home/ubuntu/repos/hero-redesign-evidence/official/`.
Comparison with the prior approved producer confirms exact DOM, decoded pixels
and geometry for all 22 non-homepage cases, exact semantic heads in all 62 head
fields, and identical homepage DOM outside the removed controls and the image
wrapper's touch-policy attributes. All nine original homepage pins remain literal.
The new screenshot hashes pin complete PNG bytes, matching the original fixture's
convention; comparison still reports decoded-pixel differences.

The official command above completed with `VI_PIXEL_DOM_GATE MATCH`; raw frozen
comparison reports 42,897 changed pixels, covered only by the exact homepage
triples and the pre-existing selector variant. The 132 comparator/evidence
regressions passed with zero failures. The six-layout screenshots and DejaVu
contact sheets are in `/home/ubuntu/repos/hero-redesign-evidence/after/` and identify
the same frozen implementation producer in `producer.json`.

### 2026-12-08 — PR #36 review remediation

The owner-approved controls contract above is rebound to final producer
`f20b2127dfbf4d08fe596a920ece276ef655d449` after mobile contact-dock clearance,
focused-pause clearance, direct comparator CLI wiring, and release-capture pause
focus fixes. The nine homepage cases were recaptured from that exact artifact.
All 22 non-homepage DOM/pixel/geometry cases and 62 semantic heads still match
the prior approved producer, and homepage DOM outside the controls remains exact.
The original frozen baseline and all nine original homepage pins are unchanged.

Homepage declaration digest:
`af0e0a2487512c252cd435fcc5ed806bea440a367335780c3252ccb9aa4a651a`.
Transport declaration digest:
`1996ed61b261c9a2dd5fdb44affba8a5ffe2b5118864a21ce8baf81ef229536f`.
Evidence is in `/home/ubuntu/repos/hero-redesign-evidence/review-official/`.

The direct `scripts/i18n-visual.mjs compare` CLI now accepts
`--homepage-contract docs/i18n-homepage-controls-a.json`, with the same frozen
PR3 and producer checks as the programmatic comparator. The official
`hero-evidence.mjs compare-vi` command calls the comparator programmatically and
already passed this declaration; it did not use the previously incomplete CLI.

The release-capture execution also required hovering the image rather than the
whole slider, and using keyboard Space after focusing the keyboard-only pause
control. Final producer, including those harness follow-ups:
`2eb8879bc17d533c61bc1ddbfe0de819f91a222f`. It was rebuilt and recaptured after
the final source edit; its nine homepage pins and all producer bindings supersede
the intermediate declaration above. The 22 non-homepage cases and 62 semantic
heads remain exact, as does homepage DOM outside controls.

Final homepage digest:
`44f978a4ec177b9eea9a111be026d049007b7ca83531b02b9dea56b137ad1a17`.
Final transport digest:
`bfe3722a834865c1625524ea1603283854b328964cd9aa0718bbe320b86b6bc4`.
Final gate evidence:
`/home/ubuntu/repos/hero-redesign-evidence/review-final-official-2eb8879/`.
The exact-boundary 390×844 reproduction checks every dot center in all six
layouts: all 30 imported-default dots are now unobscured, including with pause
focused. The real `captureFinalEvidence` browser path completed 23 screenshots
and 15 layout/viewport interactions with no new browser errors or preview writes;
that diagnostic deliberately stops before Lighthouse, not a performance rerun.

### 2026-12-08 — PR #36 focused pause stacking follow-up

The short, horizontally and vertically centered Fullwidth slide at 390×844
placed the keyboard-focused pause label below the primary CTA. Center-point
`elementFromPoint` reproduced CTA interception only in Fullwidth; the other
five layouts passed. Fullwidth media no longer creates a negative stacking
context, and its copy has its own foreground layer. Controls can therefore paint
above the copy while the photograph remains below it. This changes stacking,
not placement, and leaves the contact dock unchanged.

Producer `5c902127106f0a922cd1aa59df35f4e5f4bd2184` was rebuilt and recaptured
after the final source change. All six mobile focused-pause hit tests pass,
keyboard Space toggles persistent pause, and CTAs remain unobscured after blur.
The original frozen baseline and its transport binding remain unchanged.
All 22 non-homepage cases and 62 semantic heads match the prior approved
producer, and homepage DOM outside controls remains exact.

Homepage digest:
`5eb47c1be79d6dd78b5650f9c214d287aa3ac9c42f32ffd04e75fde97b76575a`.
Transport digest:
`2998ab99532e9daaa0aa7b39879061f90c5851a77f062e0dd3c480f31d67ab87`.
Evidence: `/home/ubuntu/repos/hero-redesign-evidence/review4-official-final/`.

### 2026-12-08 — Owner-approved Halo navigation supersedes style A

After the PR #36 review fixes, Minh approved the Halo mockup (option H) and
its supplied CSS specification for all six layouts, under the same narrowly
scoped homepage authorization. This replaces the glass arrows and pill dots:
ivory ringed dots with a detached active halo, and always-visible thin chevrons
without backgrounds. Desktop dots are 8/10px with a 28px bottom offset;
at ≤680px they are 9/11px with at least 12px bottom clearance. Icons are
26px/23px and hit targets remain 44px. The existing contact-dock clearance
raises mobile dots to 80px; the desktop right arrow remains inset to avoid the
dock. Showcase's existing 0.95 image scale is compensated on the controls only,
without changing the photograph, layout or the specified CSS control sizes.

All colors are overridable `--hero-*` custom properties in
`src/components/hero/hero-controls.css`. Dot-group arrow keys use the existing
previous/next API; the older stage-wide handler was removed. No state, timer or
slider library was added. Existing hover/focus/touch-hold pause, swipe,
reduced-motion handling and the focus-revealed pause control are preserved.

The final producer is `bcd51100b4a91f41735302cd8fb1be2815f86197`.
All nine frozen homepage states were recaptured after the final source edit.
The original baseline and baseline transport binding remain unchanged;
22 non-homepage DOM/pixel/geometry cases and 62 semantic heads match the
preceding approved producer. Homepage DOM outside navigation remains exact.
Existing `controls-a` declaration/fixture filenames and the original approval
identifier are retained for compatibility; their approved expectations now
describe this Halo producer, not the superseded style A visuals.

Homepage digest:
`fe00890eb5dbd717b4b13a5c2b6ecf5ab28166baf507dff95c3b27347c4a1333`.
Transport digest:
`ef3dbc65c1c2b784190e8826fcd7ba223b9f870a92ce619e148a165a927893c1`.
Official capture: `/home/ubuntu/repos/hero-redesign-evidence/halo-official/`.
Public evidence: `/home/ubuntu/repos/hero-redesign-evidence/halo/` contains
all six layouts at 1440×900, 390×844 and 320×700, plus contact sheets and
the exact producer/scroll metadata. Tall frames are scrolled to retain their
controls in the viewport. All 126 dot/arrow center hit tests pass at those
sizes; mobile viewport-bottom dot tests and CTA tap tests also pass.

### 2026-12-08 — Halo keyboard overflow follow-up

Producer `f3c7f4102e17c9bd497c7a884e23df3fafb072eb` fixes PR #36's
keyboard-wrap finding: when the dot row overflows, arrow keys now focus the
newly selected dot, allowing native focus scrolling to reveal it. A browser
regression with 12 real slides at 320px verifies both wrap directions across
all six layouts. No new active state or timer was introduced.

Under the same owner-approved Halo authorization, the homepage and transport
declarations are rebound to this producer. All nine homepage DOM/pixel/geometry
pins remain exactly equal to the preceding Halo capture; the original frozen
baseline is untouched. All 22 non-homepage cases and 62 semantic heads remain
exact, and homepage DOM outside controls remains unchanged.

Homepage digest:
`0bfec9b21865f53b0109319a5b90f96b10f1fa1e762f408802c80c08c8cf8d1d`.
Transport digest:
`2cf0777bb2b66e956a72004fc6dd95453e560560c6efe02bedab2f8b1f1919cc`.
Official capture: `/home/ubuntu/repos/hero-redesign-evidence/halo-overflow-official/`.
The public screenshots and contact sheets in
`/home/ubuntu/repos/hero-redesign-evidence/halo/` were refreshed from this
producer at all three requested widths.

### 2026-12-08 — Owner-approved Halo v2 sizes and image alignment

Minh requested larger controls and a lower mobile dot row. The approved v2
defaults are 10/13px dots and 32px chevrons on desktop, 11/14px dots and 30px
chevrons at ≤680px, with a proportionally enlarged detached halo. Dot targets
remain 44px and arrow targets are 48px, with slightly thicker icon strokes.
The dot-row bottom offset is 28px on desktop and exactly 14px on mobile.

The previous mobile height discrepancy came from the unconditional
`body:has(.floating-contact) .hero-dots { bottom: 80px }` safety rule, not an
oversized image wrapper. The owner explicitly approved removing that override
and rejected adaptive or scroll-dependent clearance. The dock is unchanged:
content that scrolls beneath it can be covered like other page content.

The five unrotated layouts already centred their arrows correctly. Showcase's
2-degree card rotation displaced them in opposite vertical directions. CSS
container-relative rotation compensation now centres each arrow on the visible
image and positions the horizontal dot row relative to its visible bounds,
without changing the card, image, copy or transitions.

Producer `13363fdd3e88475f4fa39436cc7628ae563fee64` was captured after the
final source edit. All nine homepage cases are rebound under Minh's explicit
approval for this change. The original frozen baseline and baseline transport
binding remain unchanged; all 22 non-homepage DOM/pixel/geometry cases and
62 semantic heads match the preceding approved producer. Homepage DOM outside
controls remains exact.

At 1440×900, 390×844 and 320×700, geometry regressions assert the dot-row gap
within 1px and each arrow centre within 2px of the visible image centre.
All 126 control centres pass hit tests without CTA overlap. Mobile checks also
cover visible control portions at initial scroll position zero, all dots with
the image bottom just above the dock, and the dock's fixed bounds/tappability.
The old artificial image-at-viewport-bottom unobscured-dot expectation is
deliberately superseded by this owner-approved dock behavior.

Homepage digest:
`897ae0e4158b419398924d89b53f78b8adb6e4b96a4ec4115865c00ef380d51a`.
Transport digest:
`c62d95b12ada7f7452ece2596dbfd8cc6f0fed7ad11471834b37e3751686427c`.
Official capture: `/home/ubuntu/repos/hero-redesign-evidence/halo-v2-official/`.
Public captures and DejaVu Sans contact sheets:
`/home/ubuntu/repos/hero-redesign-evidence/halo-v2/`.

## 2026-12-08 — hero transition flicker; unchanged visual expectations

Producer `6d51c47194c3d21f41275bd1777795e82083c570` fixes the outgoing
animation wrapper reused during rapid selections and excludes hero images from
the independent global image-load fade. The four CMS effects retain their
350ms classes; Classic retains its existing transitions and timing.

All 31 captured DOM/pixel/geometry cases and 62 semantic heads match the
preceding Halo v2 producer. All nine approved homepage triples are unchanged:
there is no pixel re-baseline or widened exception. Only the exact producer and
transport bindings are refreshed, as required for the changed JavaScript bundle.
The original frozen baseline remains untouched.

Homepage declaration digest:
`87dc293fe25d4da3c12b335544278a6ffdc36fb162bb2481b09fc317c8d7ae59`.
Transport digest:
`d00f6f5bb5a5ab66ea974b94e03d14611ed402458436a725a07a8d825928f4b0`.
Official capture and receipt:
`/home/ubuntu/repos/hero-redesign-evidence/flicker/official/`.
Read-only production recordings, before/after frame samples and videos:
`/home/ubuntu/repos/hero-redesign-evidence/flicker/`.

## 2026-12-08 — cold hero image readiness; unchanged visual expectations

Minh authorized the cold-image fix after live sampling on `873b2b9` still
found zero ready-image coverage. Producer
`38cb363718c81b461ff6614f4f4c6a7120a753f0` warms the other CMS slides'
responsive candidates after load at idle, without changing the first image's
priority. CMS selections update immediately, but their visual transition waits
for the incoming image to decode, with a 1500ms fallback. Rapid selections
cancel stale readiness callbacks. Classic is unchanged; the four CMS effects
retain their 350ms duration.

All 31 DOM/pixel/geometry captures, nine approved homepage triples and 62
semantic heads match the preceding flicker producer. No pixel expectation,
comparator exception or original frozen baseline changes. Only exact producer
and transport bindings are refreshed for the new bundle.

Homepage declaration digest:
`607fc97c0034cd17d9b19bf5b1c79b292a1f97b8418222c633e8069bd51a758c`.
Transport digest:
`ea1b64cbec682df51b4480cd91d07b8ca4eb9c799759409cc8ac837480608db2`.
Official capture, receipt and cold-cache frame evidence:
`/home/ubuntu/repos/hero-redesign-evidence/flicker/cold/`.

### 2026-12-09 — Classic settings parity: producer-only approval refresh

Minh authorized refreshing the producer/transport bindings for Classic settings
parity after the unchanged gate rejected the new source SHA. Frontend producer
`4ec94441ece982f5b12a818d9d62428fac09f206` retains the exact legacy
Classic/Fade/left/center path. Non-default Classic settings use shared CMS effects
and readiness, and reposition the fixed first-slide copy.

The retained capture matches all 31 preceding DOM/pixel/geometry cases, all nine
existing approved homepage triples and all 62 semantic heads. Pixel expectations,
comparator behavior and frozen baselines are unchanged. Only producer/transport
bindings and their approved digest literals are refreshed.

Homepage declaration digest:
`6c087d7d1b4013144478a267e1b2b69dfecde68ffd570aa3dfaf93edb128d34f`.
Transport digest:
`13fa736580af45e8c364bbbc79d9d4e165c2f8881296d8fa6b83ad04bfa116e2`.
Capture, receipt, comparisons, alignment grids and check logs:
`/home/ubuntu/repos/hero-redesign-evidence/builder/pr1/`.

Classic preview follow-up producer
`8608bc47a76aed7dd9c04c34f88155aaf0c81212` replaces the nondefault copy
column's viewport-dependent minimum with 48rem. This prevents the auto-height
admin iframe feeding its own height back into the copy minimum. Default Classic
markup, all nine homepage pins, all 31 DOM/pixel/geometry cases and 62 semantic
heads remain identical. Producer/transport bindings only are refreshed again.
Homepage digest:
`15c7093a555d80c6bfca56fdf85749585a01e8929c23441a05542d02e107203d`.
Transport digest:
`67932a7a82a9874d2ae09328e4fe6f30126656d367c4f27c1a34fced1b278026`.
Follow-up receipt: `builder/pr1/official-preview/` in the same evidence root;
stable 390/768 preview captures and 27 public alignment checks: `preview-fix/`.

### 2026-12-09 — Hero permissions: producer/transport refresh only

Producer `e29060537e0b1843a3ab61e64fcfbdb188eddb17` adds Hero RBAC without
changing public rendering. All 31 DOM/pixel/geometry cases, nine homepage pins
and 62 semantic heads remain identical to the preceding approved producer.
Only producer/transport identities and their declaration digests are refreshed;
frozen baselines and pixel expectations are unchanged.

Homepage digest:
`27c009947affb8487649b40262c7bdab931a15cf8a3279485b602657c84be7c0`.
Transport digest:
`7aff5ca83e78d203ef93f9714d3803d515e031662715ea9d1654cec99ebd68fc`.
Evidence: `/home/ubuntu/repos/hero-redesign-evidence/builder/pr2/official/`.

Hero preview follow-up producer `4bef08b83ff06cddd97449ce0e3030f53bfcf80a`
fixes responsive image candidate reselection while an admin iframe auto-resizes.
Only preview uses the stable logical viewport height; public rendering keeps its
existing sizes. All 31 DOM/pixel/geometry cases, nine homepage pins and 62 semantic
heads remain identical. Producer/transport declarations only are refreshed again.
Homepage digest:
`c991c5000c78f6e57d463f6cedc0e4257ecc2da54ac67090aa6faf2044d84417`.
Transport digest:
`ac8c85af43297753d6f08d40b92e04bfa7a17d47be01c56086db9b9d2a3dcb07`.
Receipt: `builder/pr2/official-decode/` in the same evidence root.

Deployability/review follow-up producer `00b34f94538aa7b3f29fccb1e031b28b28a0bef2`
retains identity schema 5 through a one-shot content seed backfill and adds the
publish-only admin block control. All 31 DOM/pixel/geometry cases, nine homepage
pins and 62 semantic heads remain unchanged; only producer/transport bindings
are refreshed. Homepage digest:
`7a3c089bb5962c0c252051dc960109a493358d18d55867f220d71e2f93370c39`.
Transport digest:
`fe5a1aa35f333e0c91ba37a52a1201e335578e3689ae72faba9d4085aa7d0152`.
Receipt: `builder/pr2/official-deployability/` in the same evidence root.

### Slide designer / Custom layout

Producer `d5d9118731e426c69742667f4a58b7c2449ca4b5` adds the opt-in
Custom layout and admin slide designer. The existing 31 DOM/pixel/geometry cases,
nine homepage pins and 62 semantic heads are unchanged. Only producer/transport
bindings are refreshed; no pixel expectations or frozen baselines are changed.
Homepage digest:
`10b8137025bf2e3bf49b9b63cb6f1644df50b897da7c678d57fbd21c3bdf7e67`.
Transport digest:
`a285a4b04efc21b4f8c8e1aeabe0198ea666df24ebda899ae529280732b8146f`.
Receipt: `builder/pr3/official-final/` in the same evidence root.

### 2026-12-12 — real-life photo row navigation

The UI-fixes handoff explicitly approves navigation controls on the dark
“NGOÀI ĐỜI THẬT” photo row only; the separate featured FilmStrip is unchanged.
`site/tests/fixtures/photo-row-controls.json` deliberately advances the exact
static homepage markup hash from the Hero-controls approval. The original
`vn-output.json` and `hero-controls-a.json` remain unchanged. Text nodes, headings,
links, images and the other two pages still match their existing expectations.

Before/after section captures at 1440 and 390, boundary/reduced-motion receipts,
and check logs are in `/home/ubuntu/repos/ui-fixes-evidence/`; see its `README.md`.
These section captures are not a producer-bound whole-home VI pixel approval.
The whole-document DOM/geometry gate also covers this below-fold row and needs a
new frozen-producer capture and separate declaration delivery using the process
above. No historical pixel fixture or comparator exception is changed here, and
no `VI_PIXEL_DOM_GATE MATCH` is claimed for this implementation.
