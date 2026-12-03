# PR 3: English Translations and Publication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give international wholesale buyers and visitors a natural English experience, enable deliberate VI↔EN switching and Minh's approved first-visit client-side language detection, and publish only eligible English pages. Preserve Vietnamese rendered identity outside the approved English-selector item and the narrowly scoped first-visit navigation in Task 11a; HTTP/head identity remains unchanged apart from approved publication alternates.

**Architecture:** Finish the existing site-owned dictionary and select existing DB translations through explicit locale context. Reuse PR 2's raw-readiness, canonical, hreflang, managed-head, sitemap and publication machinery. Keep effective display fallback separate from evidence of English readiness. No backfill is needed: missing live EN remains ineligible and falls back to VI for display; optional SEO overrides use the existing derived fallback.

**Tech Stack:** Existing React 19, TypeScript, TanStack Router/Start, i18next/react-i18next, Express/MySQL, Vitest, Node test runner and Playwright. No new dependency, migration, renderer or locale framework is planned.

**Baseline:** Merged PR #28, `origin/main` **35158f94d09f97bdb15a02829b3c1f1c10dc50a0**. New branch: `devin/1796257602-i18n-translations`, created directly from that remote main. PR 2 plan: `docs/superpowers/plans/2026-12-03-i18n-seo.md`; use its shipped implementation, not its historical provisional choices.

**Authorization:** This commit is **planning only**. It changes no dictionary, application code, data, publication flag, test or deployment behavior. Implementation starts after plan review; each numbered task is a separate commit/review gate, not authorization to implement the entire list unattended.

## Global Constraints and Decided Scope

- Complete every existing `site/locales/en.json` key in natural, brand-appropriate English. Write for overseas stockists, wholesale buyers and travellers; preserve BiBi Studio's Vietnamese identity. Prefer clear, warm copy over literal translations, generic luxury claims or keyword stuffing. Do not invent materials, certifications, quantities, delivery promises, prices or product facts.
- Preserve interpolation names/counts, any plural-family structure, existing JSX text boundaries, emphasis and layout. Translate dictionary values, not keys. Review the six already populated EN values as well as the 247 blanks. Do not rewrite VI copy to make English easier.
- Home/About/Contact English comes through the existing dictionary and providers. Catalogue bodies select EN DB fields per field, falling back to VI for missing/empty/whitespace-only EN. Raw EN evidence must survive adapters independently; fallback must never make a page eligible for indexing.
- Vietnamese remains unprefixed; English uses `/en` and the same slugs. Explicit switching retains the current public path, relevant query and hash. Minh has additionally approved the opt-in first-visit client-only exception in Task 11a: browser languages may select EN once, with persistent explicit/arrival choice preventing subsequent automatic redirects. No IP detection, server Accept-Language redirect, `Vary` change, `/vi`, double `/en`, private-route localization or basepath-as-locale.
- Enable English in both header and mobile drawer. On VI pages, the only visible/DOM exception is the English item's precisely pinned activation change, including removal of its coming-soon presentation. Keep the active VI row, closed trigger, other navigation, geometry, classes and effects unchanged.
- Publish through **only** `site.seo.indexableLocales`: add `en` after the copy/display work. Preserve the existing eligibility thresholds and default-only behavior for sites without an EN locale. Publication enables eligible EN index/robots, reciprocal hreflang, schema targets and sitemap entries; it does not bless fallback-only pages.
- Blog articles, titles, excerpts, stored reading-time text and SEO remain VI. `/en/blog*` keeps VI canonical/language metadata, noindex and no EN discovery, as in PR 2. Translate the dictionary's blog UI labels, not blog records; surrounding navigation may be English. Fix root-relative public links inside EN blog bodies without translating or resaving stored HTML.
- VI **rendered identity** stays fixed except the English selector item. Publication necessarily adds eligible EN alternate links to VI **heads**; pin those exact policy-derived metadata additions separately. This is already required by the publication decision, not permission for arbitrary head/body changes. PR 2's language additions are already in the new baseline and need no fresh allowance.
- Preserve Reveal, ImageFade, carousel/hero timers, parallax, scroll/split-word/tilt/filmstrip/magnifier/transition/gallery effects, images, typography and DOM boundaries. No global overflow hiding, font shrinking, effect disabling or layout redesign to conceal bad translations.
- No backfill, production DB writes, seed replay, migration or deployment. No CI/workflow/ops/hosting changes, new scheduled suite or live DB/SSH/cPanel action. Leave optional EN SEO overrides and unknown specifications empty; live records missing required raw EN remain ineligible while their visible fields fall back to VI.
- Keep explicit providers/translators, per-router locale isolation, serializable Start context, failed-load fallback, VI-only cold startup and managed-head handoff. Do not reintroduce global locale state.

## Seed Inventory — Read-Only Planning Evidence

Source: `src/data/content-seed.generated.json` at the baseline above; SHA-256 `c0db4079b44769aabd357240900d17c47bf537af78579ba29b1715d31c4fdcab`. A read-only rebuild through `buildContentSeed`/`readCatalogueAssets` confirmed `SEED_SOURCE_MATCH true` against the TS source. This is the checked-in seed, **not a production inventory or a claim that existing English copy is approved**. No DB connection was made for these counts. Empty means missing/null/non-string or a string whose JavaScript `trim()` is empty.

| Seed entity | Records | EN field | Empty | Filled |
| --- | ---: | --- | ---: | ---: |
| Products | 74 | `nameEn` | 0 | 74 |
| Products | 74 | `shortDescriptionEn` | 0 | 74 |
| Products | 74 | `descriptionEn` | 0 | 74 |
| Products | 74 | `imageAltEn` | 0 | 74 |
| Products | 74 | `seoTitleEn` | 74 | 0 |
| Products | 74 | `seoDescriptionEn` | 74 | 0 |
| Products | 74 | `materialEn` | 74 | 0 |
| Products | 74 | `formatEn` | 74 | 0 |
| Product types | 6 | `translations.en.name` | 0 | 6 |
| Product types | 6 | `translations.en.plural` | 0 | 6 |
| Product types | 6 | `translations.en.tagline` | 0 | 6 |
| Collections (`productCategories`) | 7 | `translations.en.name` | 0 | 7 |
| Collections (`productCategories`) | 7 | `translations.en.tagline` | 0 | 7 |
| Collections (`productCategories`) | 7 | `translations.en.intro` | 0 | 7 |

- The 148 empty EN SEO overrides are optional: all 74 seeded products already have the raw EN name/long description required for product eligibility. They can use PR 2's EN-derived SEO fallbacks; filling overrides is editorial refinement, not a new readiness requirement.
- All 74 `materialVi` and all 74 `formatVi` values are also empty. Do **not** invent 148 English specifications. Keep them empty until an operator has verified source facts.
- All 6 types and 7 collections have the listed EN copy. No draft data or backfill will be produced. Missing live fields use VI display fallback and retain the existing eligibility rules; unknown/live-only records must not be guessed.
- Dictionary: **253 VI keys, 253 EN keys, 247 empty EN values, 6 populated EN values**. Planning batches below partition the existing keys: 60 shared chrome, 94 remaining UI/SEO, 36 Home, 53 About, 10 Contact. Any additional brand-only key needs an explicit owner and updated coverage/export count.

Reproduce the data counts without importing the app, connecting to a database or writing files:

```sh
node --input-type=module -e '
import fs from "node:fs";
const seed = JSON.parse(fs.readFileSync("src/data/content-seed.generated.json", "utf8"));
const blank = value => typeof value !== "string" || !value.trim();
const fields = {
  products: ["nameEn", "shortDescriptionEn", "descriptionEn", "imageAltEn", "seoTitleEn", "seoDescriptionEn", "materialEn", "formatEn"],
  productTypes: ["name", "plural", "tagline"],
  productCategories: ["name", "tagline", "intro"],
};
for (const [kind, keys] of Object.entries(fields))
  for (const key of keys)
    console.log(kind, key, seed[kind].length, seed[kind].filter(row => blank(kind === "products" ? row[key] : row.translations?.en?.[key])).length);
const en = JSON.parse(fs.readFileSync("site/locales/en.json", "utf8"));
console.log("dictionary", Object.keys(en).length, "empty", Object.values(en).filter(blank).length);
'
```

## Review Focus and Owner Decisions

1. Copy review is substantive: correct meaning, natural English, Vietnamese proper names and a consistent wholesale/travel voice. Automated completeness checks cannot approve prose or certify claims. Preserve product facts and existing non-empty DB translations.
2. **Decided:** no backfill task or data-writing artifact. Seed core EN is complete and SEO overrides are optional. Live missing EN stays ineligible and falls back to VI on display.
3. **Decided editorial:** US English (`color`, `traveler`), a warm/plain trade-and-travel tone, and Vietnamese dish/place/collection names kept as the brand uses them. Do not silently rewrite existing non-empty DB translations.
4. No publication-policy decision remains open: EN publication and selector activation are approved scope. Minh reviews the translation table and VI/EN screenshots before merge/activation. This plan does not authorize deployment. No extra blog banner is assumed; the required blog task is the link fix.
5. **Newly approved by Minh:** first-visit language detection in Task 11a, after the explicit switcher. This supersedes the earlier no-persistence/no-browser-detection constraint only for that task's client-side behavior. Plan update only now; neither detection nor its site-config opt-in is implemented or enabled by this documentation change.

---

## Task 1: Pin PR 2 Baselines and the Exact PR 3 Delta Contract

**Files:** New `tests/fixtures/i18n-translations/` baseline/README/delta fixtures; extend `scripts/i18n-visual.mjs`, `scripts/i18n-visual.test.mjs`, `tests/admin/i18n-seo-invariants.test.tsx` and `backend/test/seo-locale-baseline.test.mjs` only for the narrow new contract. Compose with `tests/fixtures/i18n-seo/head-delta.mjs` rather than replacing its frozen evidence. Reuse `docs/i18n-visual.md`, `scripts/seo-evidence.mjs` and the existing isolated fixture server.

**Interfaces:** Immutable control at `35158f9`; exact header/drawer English-item before/after DOM contract and policy-derived VI alternate additions. Keep raw evidence separate from any approved comparison transform.

- [ ] **RED:** mutations outside the English item, wrong active VI row, changed label/target/attributes, extra menu changes, incorrect/missing alternates, new head/schema fields, moved inline scripts, changed images/classes/timers and unrelated pixels must fail. Include paired odd-shape baseline/candidate cases, not candidate-only mutations.
- [ ] **Implement:** capture fresh independent main controls with identical seed/media/fonts/clock. Pin only the EN item's allowed control semantics, coming-soon removal and activation styling. Compare every pixel outside its exact region; validate the approved interior against explicit before/after fixtures so the region cannot hide arbitrary text/styles. Closed-menu VI views remain zero-delta. Do not mask the header/drawer or ignore all head tags.
- [ ] **Preserve existing HTTP gate:** retain the original PR 2 frozen baseline and its existing language-only validator. Compose the exact new alternate-cluster validator with it, using independently declared path/readiness fixtures, so the full check still accepts only the cumulative approved changes. Do not refresh old expected bytes from candidate output, derive expectations from the candidate head, or allow alternate tags anywhere in the body. Pin any actual managed-head placement explicitly.
- [ ] **GREEN:** `node --test scripts/i18n-visual.test.mjs`; focused VI-invariant tests; control/control comparison must be MATCH. Record asset provenance; any unexpected new bundle/seed difference needs its own review, not an automatic exemption.
- [ ] **Acceptance/commit:** reproducible new-main baseline and mutation-tested allowance before feature changes. `test(i18n): pin PR3 selector and publication deltas`.

## Task 2: Translate Shared Navigation and Contact Chrome (60 Existing Keys)

**Files:** `site/locales/en.json`; `site/tests/i18n-page-copy.test.tsx` and a site-owned translation review/completeness test as needed.

**Ownership:** `nav`, `header`, `footer`, `search`, `card`, `contact`, `contactBand`, `productBar`, `floating`, `backToTop`, `language`, `close`, `goHome`, `pagination` prefixes only. Dictionary wording does not enable the selector yet.

- [ ] **RED:** assert this owned key set has meaningful English, preserved interpolation/plural structure and no key mismatch. Render long navigation, enquiry labels, drawer and search states with an explicit EN provider.
- [ ] **Implement:** concise trade/travel-appropriate labels; retain configured contact facts and brand name. No VI edits or markup/layout changes.
- [ ] **GREEN/review:** locale tests, `npx vitest run --config vitest.admin.config.ts site/tests/i18n-page-copy.test.tsx`; inspect labels at 412/1440 and review all 60 rows.
- [ ] **Acceptance/commit:** this batch complete; other EN blanks remain intentionally pending. `feat(i18n): translate shared English navigation and labels`.

## Task 3: Translate Catalogue, SEO and Remaining UI Copy (94 Existing Keys)

**Files:** `site/locales/en.json`; site-owned copy tests; existing `tests/admin/seo-foundation-messages.test.ts`, `tests/admin/seo-parity.test.ts`, `tests/admin/seo-locale-head.test.tsx` as assertions require.

**Ownership:** Every existing key outside Task 2 and `homePage`/`aboutPage`/`contactPage`: catalogue filters/details, SEO, blog UI, privacy, errors, empty/loading/gallery/magnifier and diagnostic labels. This includes `home`/`about` metadata and all 18 projected SEO messages; blog metadata still selects VI under policy.

- [ ] **RED:** check complete ownership/placeholder preservation, meaningful raw SEO text, interpolation with realistic names and plural counts, empty/error states, and no publication from copy alone.
- [ ] **Implement:** natural titles/descriptions rather than literal source syntax. Preserve stockist enquiry positioning (no cart/price/availability claims). Translate every key even when a route intentionally continues selecting VI.
- [ ] **GREEN/review:** locale/SEO-message tests, focused locale-head tests; review the 94-row batch. EN remains unpublished until Task 13.
- [ ] **Acceptance/commit:** all non-page-body dictionary keys complete with unchanged VI heads except future approved publication additions. `feat(i18n): translate catalogue and English metadata copy`.

## Task 4: Translate the Home Dictionary Body (36 Existing Keys)

**Files:** `site/locales/en.json`; `site/pages/home.tsx` only if an unlocalized literal is found; `site/tests/i18n-page-copy.test.tsx`.

- [ ] **RED:** EN provider renders translated `homePage.*` text, slide/CTA content and split emphasis; VI fixtures stay byte-identical. Preserve interpolation and hero timer assertions.
- [ ] **Implement:** warm brand introduction, Vietnam-inspired stationery and clear trade/visitor calls to action. Fit existing hero line lengths and cards without layout/effect changes.
- [ ] **GREEN/review:** page-copy plus existing performance/hero timer tests; inspect Home at both widths, including slides and drawer. Review all 36 entries.
- [ ] **Acceptance/commit:** no untranslated page-authored Home copy or new promises. `feat(i18n): translate the English home page`.

## Task 5: Translate the About Dictionary Body (53 Existing Keys)

**Files:** `site/locales/en.json`; `site/pages/about.tsx` only for a proven extraction gap; site-owned copy/VI-output tests.

- [ ] **RED:** verify all `aboutPage.*` values, timeline/stat/value/caption text and emphasis boundaries under EN; protect original VI output and factual config.
- [ ] **Implement:** natural brand storytelling grounded in the VI source. Preserve dates, quantities and provenance; do not imply unverified handmade/sustainable/certified claims.
- [ ] **GREEN/review:** page-copy/VI-output tests; inspect long sections at 412/1440 and review all 53 entries.
- [ ] **Acceptance/commit:** complete, readable About prose in the existing layout. `feat(i18n): translate the English about page`.

## Task 6: Translate Contact and Close Dictionary Completeness (10 Existing Keys)

**Files:** `site/locales/en.json`; `site/pages/contact.tsx` only for extraction gaps; site-owned copy/completeness tests.

- [ ] **RED:** `contactPage.*` rendered in EN; all configured EN keys now nonblank/non-placeholder-only, exact key parity, interpolation/plural compatibility and an exhaustive 253-key ownership check.
- [ ] **Implement:** clear wholesale/general enquiry wording and directions without changing contact values or promising service terms. Audit any discovered page literals; new brand keys need matching locale coverage, unchanged rendered VI and a documented count adjustment.
- [ ] **GREEN/review:** `node --test scripts/site-locales.test.mjs scripts/site-locales-bundle.test.mjs`; site page-copy/contact-component tests and completeness test. Blank site must not acquire BiBi keys or an EN import.
- [ ] **Acceptance/commit:** every existing dictionary key translated; naturalness still requires Minh's table review. `feat(i18n): complete English contact and dictionary copy`.

## Task 7: Select Product DB Translations in Visible Catalogue Surfaces

**Files:** Modify `src/data/catalogue.ts` (`tx`), `src/lib/content-adapter.ts`, `src/components/catalogue-card.tsx`, product listing/detail leaves and their product UI callers; create a small explicit-context catalogue text selector if needed and `src/lib/content-adapter.test.ts`; extend existing catalogue/component tests.

**Interfaces:** Replace VI-only `tx(l)` usage with a locale-scoped selector from the guarded provider or explicit locale argument, never a mutable global. Keep raw API `seoContent` apart from effective display values. VI selection retains today's exact output.

- [ ] **RED:** name/description/alt/material/format and supported localized attributes choose EN independently; null/missing/empty/whitespace EN falls back field-by-field to VI; mixed products do not become globally English-ready. Cover list/detail/cards/search/accessibility, cold/API/fallback data and VI↔EN navigation.
- [ ] **Implement:** show EN DB values without a loader refetch race or mutation of API/bundled records. Keep numeric attributes, codes, slugs, images, sort/filter behavior and data identity unchanged. Do not translate unknown specifications or use VI SEO fields for EN heads.
- [ ] **GREEN/review:** content-adapter/catalogue tests, existing route/basepath/runtime tests, VI identity. Inspect representative product/listing screens in both languages.
- [ ] **Acceptance/commit:** localized visible product content and unchanged raw readiness/VI rendering. `feat(i18n): render localized product content with VI fallback`.

## Task 8: Select Type/Collection DB Copy and Localize Site-Owned Catalogue Text

**Files:** `src/lib/catalogue-taxonomy.ts`, type/listing/collection UI callers, `src/lib/catalogue-attributes.ts`, `site/catalogue.config.ts`, `src/data/catalogue.ts` (EN seed spellings only) and site-owned dictionary keys if needed; `src/lib/catalogue-taxonomy.test.ts`, catalogue attribute/contract tests and site tests. Extend shared config types/blank fixture only if existing localized contracts cannot represent the needed values.

- [ ] **RED:** type name/plural/tagline, collection name/tagline/intro, grouping labels and accessibility text select EN independently; empty EN uses VI, unknown taxonomy stays identifiable, hidden records stay hidden. Cover bundled fallback, API updates and locale transitions without stale labels.
- [ ] **Implement:** reuse the selector from Task 7. Audit `collectionPages` theme labels and the motivation quote, which are currently VI literals; localize these through site-owned data/dictionary without changing VI bytes, order, markup or grouping keys. Do not put BiBi prose into core.
- [ ] **Editorial:** normalize the bundled EN seed in `src/data/catalogue.ts` to US English (`flavours` → `flavors`, `travellers` → `travelers`, `colours` → `colors`, and other British spellings). Preserve every VI value, proper name and factual field; do this in Task 8, not the earlier page-copy tasks.
- [ ] **GREEN/review:** taxonomy/attribute/contract tests, one-locale blank tests and VI identity. Review representative type and collection screens at both widths.
- [ ] **Acceptance/commit:** no accidental VI-only catalogue chrome on English screens, apart from deliberate per-field missing-data fallback. `feat(i18n): localize taxonomy and collection storytelling`.

## Task 9: Export the VI | EN Review Table for Minh

**Files:** `scripts/i18n-translation-table.mjs` and Node test; generated review artifact at `/home/ubuntu/repos/seo-audit-artifacts/i18n/pr3/review/translations.md`, recorded with its digest in the receipt.

- [ ] **RED:** exhaustive key/record coverage, deterministic ordering, readable Markdown escaping for pipes/newlines/markup, exact placeholder retention and clear missing/fallback states. No network or data writes other than the explicitly requested output file.
- [ ] **Implement:** export `source/key or record/field | VI | EN | status` with source SHA. Include all dictionary entries, site-owned catalogue translations and existing seed EN content; distinguish translated values, derived SEO and factual unknowns. Do not silently present VI fallback as translated EN or generate backfill proposals.
- [ ] **GREEN/review:** Node export tests and row-count reconciliation with Task 6 and the seed inventory. Give Minh the artifact for editorial review; record requested revisions in the owning copy task, regenerate deterministically and retain approval against the final digest.
- [ ] **Acceptance/commit:** readable, complete VI/EN review table; no automatic claim of approval. `docs(i18n): export English translation review table`.

## Task 10: Fix Locale-Preserving Root-Relative Links in Blog Bodies

**Files:** `src/lib/content-html.ts`, `src/routes/{-$locale}.blog.$slug.tsx`, existing `src/lib/locale-path.ts` helper only if a gap is demonstrated; `tests/admin/article-render.test.ts`, locale-path tests and `tests/e2e/i18n.spec.mjs`.

**Interfaces:** Pass an explicit, operation-scoped href mapper/locale to the article renderer; reuse `localizedHref`. Cover both sanitized HTML and legacy editor JSON link marks; static `ContentBlock` paragraphs remain plain text. Never use a global locale or resave translated HTML.

- [ ] **RED:** `/products/...`, `/collections/...`, `/about`, `/contact` retain current EN context and exact query/hash; blog-body links to `/blog*` stay VI/unprefixed, including existing `/en/blog*` links. VI output remains byte-identical. Test already-prefixed paths, home, basepath contract, fragment-only, mailto/tel, external/absolute/protocol-relative URLs, private/API/media/download paths and malformed/unsafe URLs. No double prefix or sanitizer bypass.
- [ ] **Implement:** rewrite only recognized public anchor destinations after the existing sanitizer's safety decision. Leave images, embedded media, TOC anchors, external link attributes, article prose and stored DB content untouched; memoization must include locale so Back/Forward cannot retain wrong links.
- [ ] **GREEN/review:** article/locale-path tests, rich-content sanitizer tests and a real EN blog-body navigation case. Blog VI canonical/lang/noindex and no EN discovery stay strict.
- [ ] **Acceptance/commit:** deferred PR 1 root-relative link issue fixed without translating blog records. `fix(i18n): preserve locale in blog body links`.

## Task 11: Enable the English Item Without Automatic Navigation

**Files:** `src/components/language-switcher.tsx`; existing locale-path/provider/navigation helpers as needed; `tests/admin/language-switcher.test.tsx`, locale-path/runtime tests and explicit i18n E2E.

- [ ] **RED:** header and drawer pointer/keyboard VI↔EN activation, active language from the committed guarded provider (not `site.defaultLocale`), exact current slug/query/hash preservation, home/trailing/encoded path behavior, Back/Forward and resource-load failure/retry. Merely rendering, opening, focusing or prefetching must not change locale or URL. Blank site offers no EN.
- [x] **Implement:** use the existing typed public-path mapping and router navigation. Enable only configured inactive locale entries with accessible controls; preserve the active VI entry/closed trigger and every unapproved VI byte. Remove EN coming-soon state; close the appropriate menu after activation without changing drawer/effect behavior. Explicit choices persist through guarded localStorage; first-visit detection follows in Task 11a.
- [ ] **GREEN/review:** switcher/locale-path/provider/runtime tests and VI delta mutations. Confirm no eager EN dictionary fetch on a cold VI visit, and no prefetch-induced provider/head change.
- [ ] **Acceptance/commit:** deliberate, reversible switching with Task 1's exact English-item delta only. `feat(i18n): enable explicit English language switching`.

## Task 11a: Detect Language on the First Human Public Visit (Approved)

**Preference/timeout safety (review clarification):** Store the first-visit decision only for a browser-language default-locale match or an actual ready-counterpart redirect; retain explicit-switch and direct non-default-arrival recording. Excluded, absent, unready, failed or timed-out lookups store nothing. Bound pre-mount readiness to one second, mount the original page on failure, and ignore late answers. Regressions cover an English-browser visit to an unready product followed by a ready page, which must still redirect.

**Files:** a pure decision helper beside the existing locale-path/provider/navigation helpers; client bootstrap in `src/main.tsx`, before `createRoot().render()` and locale startup; optional `i18n.autoDetect` in `src/platform/site-contract.ts` and `site/site.config.ts`; switcher preference integration; shared SEO readiness helper if extraction is necessary; focused core unit tests, `tests/e2e/i18n.spec.mjs`, and VI visual-harness/provenance tests/docs. The blank site leaves the option absent/off. No HTTP negotiation, SEO eligibility-rule or publication-gate change.

**Contract:** On the first unprefixed default-locale public page with no valid stored choice, match browser languages case-insensitively by primary subtag against the site's configured locales. Any default-locale match anywhere in the preference list stays put. Otherwise select the first browser-preferred configured locale (configured order breaks primary-subtag ties); if none match, use the configured `autoDetect.fallbackLocale`. Validate that the fallback is configured; BiBi opts in with `en`, while the blank site stays absent/off. No `vi`/`en` literals in core. Replace-navigate only if the selected locale differs from the default AND the counterpart route exists AND its raw content passes the shared SEO readiness policy. A route that merely supports a locale prefix or renders VI display fallbacks is not sufficient. Retain exact path/query/hash through the existing basepath-aware mapper, without adding a history entry or introducing a prefix twice. For BiBi this preserves the approved behavior: any `vi*` preference stays VI; an unmatched browser uses EN only when that page is EN-ready.

- [ ] **RED — decision matrix:** languages (mixed order/case, primary subtags, unavailable/malformed input, an unsupported browser language and configured fallback), stored configured-locale choice, opt-in/locales, path, independently supplied counterpart existence and shared readiness, UA and `navigator.webdriver`. Include a site whose default and alternative locales are neither VI nor EN. Any stored preference suppresses every later automatic redirect: stored VI stays VI for an English browser, and stored EN does not force a later VI URL back to EN. Test default-locale matches later in the preference list, route-exists-but-unready product/type/collection/static pages, absent/error counterparts, cold configured-locale arrivals, repeat evaluation, storage failures, exact query/hash/encoded-path retention and no loop.
- [ ] **Preference:** use a guarded localStorage adapter, without a global mutable locale or a cookie sent to the server. Record every explicit configured-locale switch and arrival on a configured non-default-locale URL; record the first-visit choice too, including default-language browsers staying put. Use the stored value only to suppress future detection, not to silently rewrite later URLs. Blocked/malformed storage must not break rendering; cover persistence and failure behavior explicitly.
- [ ] **Exclusions:** no automatic detection/navigation for `/admin` or descendants, blog index/article/pagination/query/hash variants (VI-only content), nonpublic/API/assets paths, missing/error pages, or absent/unready counterparts. Exclude `navigator.webdriver` and case-insensitive crawler/auditor/preview UA patterns: Googlebot, Bingbot/BingPreview, Google-InspectionTool, AdsBot, Storebot, GoogleOther, Applebot, DuckDuckBot, Baiduspider, YandexBot, common crawler/spider tokens, Lighthouse/PageSpeed/Chrome-Lighthouse, facebookexternalhit/Facebot, Twitterbot, Slackbot, Discordbot, TelegramBot, LinkedInBot, Pinterestbot, WhatsApp and Zalo previews. Cover representative strings from each category and normal human UAs. Do not infer a counterpart by blindly prefixing a pathname. Keep explicit switcher behavior separate from automatic-detection exclusions.
- [x] **Readiness:** reuse (or extract without changing semantics) the raw-content/static-path readiness decision already used by the shared SEO locale policy; do not duplicate it in the detector or treat display fallback as translation. Resolve actual product/type/collection/static counterparts through existing route/content helpers. Both existence and readiness must be true; missing content, lookup failures or uncertainty stay put. Publication remains owned by the existing `indexableLocales` gate, not a new detection flag. The latest implementation request explicitly enables BiBi auto-detection now; this supersedes the earlier Task 12 opt-in timing without publishing English SEO. Blank site remains off.
- [ ] **Implement:** gate and resolve the decision in the client bootstrap before the first React render/mount, before locale startup and before any analytics/page-view initialization. Resolve a candidate's counterpart/readiness before mounting; do not mount VI and redirect in an effect. A redirect replaces the URL and stops the original bootstrap; only the final page initializes analytics, preventing a VI UI flash and double page view. Cover ordering with render/mount and analytics spies. Preserve existing HTML shell bytes. SSR must not read browser languages/storage or redirect. Do not add server Accept-Language handling, `Vary`, request-dependent SSR/head content, cookie-driven SEO, new indexability rules, or eager EN resources for VI browsers/exempt visits. Use existing guarded locale loading and managed-head handoff, not a new locale state/framework.
- [ ] **E2E:** isolated `en-US` first visit to an EN-ready VI public route replaces to its `/en` equivalent with path/query/hash intact; `vi-VN` stays put; explicit switch back to VI is remembered on reload/new VI arrival; parameterized visits for each listed crawler/auditor/preview UA stay VI. Prove an existing but EN-unready product stays VI; stored VI overrides English browser detection; direct EN arrival records EN; `webdriver=true` skips detection; no VI mount or intermediate VI analytics event occurs before an automatic replacement. Human-browser E2E contexts explicitly simulate `webdriver=false` only in the i18n fixture; there is no production test bypass.
- [ ] **VI gates:** pin `vi-VN` browser locale (or seed a stored choice) in visual controls and candidates, and record that choice in capture provenance. Do not rewrite frozen fixtures or normalize away redirects. Keep the VI HTTP/head identity gate unchanged and prove GET/HEAD/no-JS output has no redirect, new `Vary` or language-dependent response. Existing provider-isolation, resource-failure and Back/Forward contracts remain strict.
- [ ] **GREEN/review:** decision/storage/switcher/locale/provider tests, the four required first-visit E2E cases plus exemptions, VI visual comparison, existing HTTP identity, full `npm run check`, blank-site check and explicit i18n E2E. Keep this a separate implementation/review commit after Task 11, before publication. `feat(i18n): detect language once for first public visit`.

## Task 12: Publish Eligible English Pages Through the Existing Gate

**Files:** `site/site.config.ts`; expected-output fixtures/tests in `tests/admin/seo-locale-head.test.tsx`, backend SEO policy/HTTP/sitemap tests and existing SEO/i18n E2E; publication documentation as needed. Do not create another publication flag.

- [ ] **RED:** real default-site configuration includes `en`; eligible static/product/type/collection pages get consistent index/robots headers, self-canonical, reciprocal VI/EN/x-default and sitemap pairs. Missing, fallback-only, whitespace-only and invalid paths stay protected. Test partial live data even though seed EN core fields are complete.
- [ ] **Implement:** add `en` to `seo.indexableLocales` only. Keep all existing readiness thresholds, missing-page 404s, canonical targets and Organization identity. Maintain explicit withheld fixtures rather than deleting their assertions when production defaults change. Update stale PR 2 documentation that still describes production as intentionally unpublished.
- [ ] **GREEN/review:** backend policy/resolver/HTTP/sitemap and frontend head suites, both original-URI/API transports with GET/HEAD, no-JS/hydration/client navigation, VI alternate delta gate. `/en/blog*` never becomes indexable or appears in EN alternates/sitemap.
- [ ] **Acceptance/commit:** publication mechanics on the actual configuration, not test-only EN; no deploy or operator apply. `feat(seo): publish eligible English pages`.

## Task 13: Close Cross-Surface and Blank-Site Regression Coverage

**Files:** Existing `tests/e2e/i18n.spec.mjs`, `seo.spec.mjs`, affected frontend/backend tests, `docs/build-and-deploy.md`, `docs/new-site.md`, `docs/i18n-visual.md` and `AGENTS.md` only where the shipped contract changes. No workflow or suite-registry edits.

- [ ] **Tests first:** real isolated DB fixtures with complete/partial/empty EN, custom live-only records, type/product slug collision, Unicode slugs and missing/error pages. Assert visible EN selection independently from SEO readiness. Include cold/concurrent SSR, no-JS/hydration, rapid VI↔EN switching, Back/Forward and one managed head. If existing behavior already passes, add regression coverage without speculative production changes.
- [ ] **Blank:** one configured locale, no EN file/import/request/option/discovery or auto-detection when the option is absent/off; core not dependent on BiBi prose or optional collection content. Keep default-locale startup and provider isolation intact.
- [ ] **GREEN:** `npm run check`, `node scripts/check.mjs blank-site`, `node scripts/check.mjs e2e i18n`; retain exact summaries and current VI HTTP identity results. Explicit i18n remains manual; no new automatic suite.
- [ ] **Acceptance/commit:** deploy/backfill/manual approval instructions reflect reality and tests prove all surfaces agree. `test(i18n): gate published English and single-locale compatibility`.

## Task 14: Capture Final VI Identity, EN Layout and Minh Screenshots

**Files:** `scripts/i18n-visual.mjs`/test and `docs/i18n-visual.md` only for explicit EN capture support if needed; final report/receipts/screenshots live under `/home/ubuntu/repos/seo-audit-artifacts/i18n/pr3/final/` rather than committing bulky captures.

**Matrix:** Existing ten `SEO_ROUTES`: Home, products index, type listing, product detail, collections index, collection detail, blog index, article, About, Contact. Capture VI and corresponding `/en` URLs at **412 and 1440**, retaining established closed/open drawer states (30 states per locale). Include blog-as-Vietnamese expectations, realistic long content, product fallback and empty/error smoke states separately.

- [ ] **Harness tests first:** explicit locale selection validates configured locales and records it in provenance; default VI capture is unchanged. Mutation tests reject missing routes/states, changed outside-selector DOM/pixels, wrong selector activation, overflow hidden to conceal copy, unrelated head deltas and changed assets/fonts/seed. Do not alter the fixed route set globally for existing consumers.
- [ ] **VI capture:** use `scripts/i18n-visual.mjs` against fresh independent `35158f9` controls with identical isolated DB/media/fonts/clock and a pinned `vi-VN` browser locale (or explicit stored choice), recorded in provenance so Task 11a cannot auto-navigate the capture. Preserve raw captures. Require MATCH under only the Task 1 selector and publication contract; report exact inside-item and outside-item pixel results, DOM/class/geometry/head deltas and all asset provenance. No broader normalization or new error suppression.
- [ ] **EN capture:** use the same harness/fixtures at both widths, inspect all ten types visually and exercise only the required menu/long-content states. Assert no page overflow and inspect actual text/CTA/form bounds for clipping; scroll-width alone is insufficient. Fix copy first, never hide it with new truncation, disabled effects or global CSS. Retain intentional existing design constraints explicitly in the receipt.
- [ ] **Minh evidence:** produce an indexed VI/EN screenshot set for all ten route types and both widths, readable translation-table artifact, and representative product/head/sitemap evidence from the final published config. Bind source/artifact/seed/config/table hashes and screenshot paths to the final receipt. Identify intentional VI blog text and any unfilled factual data clearly.
- [ ] **Final GREEN:** rerun after the last edit: `npm run check`, `node scripts/check.mjs blank-site`, `node scripts/check.mjs e2e i18n`; retain visual comparison line and test output. Resolve real failures without weakening gates. No production requests.
- [ ] **Acceptance/commit:** Minh receives complete review evidence; approval is recorded before merge/hosting activation. `test(i18n): verify English layouts and final Vietnamese identity`.

## Execution and Review Contract

- Dependencies: Task 1 before feature work; copy Tasks 2–6 can be reviewed separately but share one JSON file and must not be edited concurrently. Task 7 → 8; Tasks 6/8 → 9. Task 10 is independent after Task 1. Task 11 follows copy/display work, then Task 11a adds the approved first-visit exception in its own review commit. Tasks 6–11a feed 12; all feed 13 → 14. No simultaneous edits of locale context, the dictionary or visual fixtures.
- Each implementation task: focused TDD/contract coverage first, implement only its scope, run its targeted checks and **full `npm run check` before reporting**, inspect diff/status, commit named paths, push and wait for its review before advancing. Do not label prose or screenshots approved until Minh has reviewed them. Fix review findings in focused follow-ups without rewriting pushed history.
- The planning-only commit changes this file alone. Its source inventory/counts are read-only; no translation, CSV, draft data, test fixture or application behavior is delivered yet.
- Final owner handoff: reviewed VI/EN table and screenshot index, green full/blank/i18n checks, precise VI delta report and eligible/unready/blog publication evidence. Hosting deployment remains a separate human action. Missing live EN is not backfilled by this PR.
