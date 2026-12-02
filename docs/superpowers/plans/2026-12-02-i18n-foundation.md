# PR 1: i18next Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish typed, site-owned localization and optional `/en` public routes without changing Vietnamese output or enabling the English switcher.

**Architecture:** Keep Vietnamese at existing URLs and nest only public routes under TanStack's optional `{-$locale}` segment. Load one asynchronously imported, build-resolved JSON dictionary for the requested language, expose i18next through the existing translation facade plus a reactive hook, and retain the `site/` boundary. This PR supplies transport/routing compatibility, not the bilingual SEO or completed English content scheduled for PRs 2 and 3.

**Tech Stack:** React 19, TypeScript, existing TanStack Router 1.170.41/router plugin 1.168.42, Vite 8, new `i18next` and `react-i18next`, Vitest, Node test runner, Playwright.

**Spec:** `/home/ubuntu/repos/seo-audit-artifacts/i18n/design.md` (approved Vietnamese design; read before execution). Repository reference: main `f629bf68ddb5119f3e751c921fdee4143591a1da`. This document covers **PR 1 only**.

## Global Constraints

- `VN: URL hiện tại giữ nguyên`; Vietnamese stays unprefixed; English uses `/en` with shared slugs. Do not use the router basepath as a language selector.
- `Không dịch admin (giữ tiếng Việt). Không dịch blog`; no admin translation, blog translation, schema migration, DB backfill, or product-content localization in PR 1.
- `Không tự chuyển ngôn ngữ theo trình duyệt / IP`; URL only, no locale cookie/localStorage, browser detection, IP detection, or automatic language redirect.
- Resources are `site/locales/vi.json` and `site/locales/en.json`; core imports site resources only through `src/platform/site.ts`. Blank site has only `vi.json` and `locales: ["vi"]`.
- Move the existing **149** interface keys and all home/about/contact copy into JSON. Keep Vietnamese characters, spaces, punctuation, interpolation, text-node boundaries, DOM structure, classes, image attributes, Reveal, ImageFade, motion props, carousel and timers unchanged.
- English values may be empty in PR 1; empty values fall back to Vietnamese. Completed translations and Minh's translation-table/screenshot approval belong to PR 3. Keep the English menu item disabled/coming-soon until then.
- PR 2 owns language-specific canonicals/head/schema, hreflang, bilingual sitemap, blog canonical exceptions, and product EN SEO migration/API work. PR 1 must not present incomplete English URLs as indexable localized pages.
- No `ops/`, deployment, CI workflow, calibration guard, gallery-asset, or perf-branch changes. Necessary Vite/type/check wiring belongs to the owning task below, not a tooling refactor.
- VN identity means exact rendered DOM/text/attributes and exact SSR head. For raw built HTML comparisons, normalize **only** fingerprinted entry/CSS filenames and release identity fields; changed source necessarily changes asset hashes. Retain raw originals and an explicit normalization manifest; do not normalize whitespace, tags, attributes, content or link URLs.

## Review Focus

1. Optional route ambiguity: `/products/notebooks` remains a type listing, `/en/products/...` preserves the locale, and unsupported prefixes never become arbitrary locales (Tasks 5–6).
2. Preload/navigation races: hovering EN links or a slow aborted EN navigation must not change the visible VN dictionary or another router's state (Tasks 3 and 6).
3. Content fidelity: interpolation, rich JSX boundaries and whitespace must survive extraction without extra spans, escaping changes or animation timing changes (Tasks 2, 4 and 9).
4. Boundary/payload isolation: a one-locale site never resolves an EN import; ordinary Vietnamese startup/navigation never downloads EN; a failed locale fetch never silently rewrites the URL (Tasks 2–3 and 8).
5. Interim SEO/admin safety: direct `/en` links work without turning `/en/admin` into an admin route or publishing partial English content to search (Task 7).

---

## Decisions grounded in current code

- `src/platform/site.ts` currently imports `@site/messages/vi`; `site-contract.ts` holds 149 runtime keys and `Messages`; `t()` only calls `fill()`. Preserve call-site key safety and the legacy `{name}` interpolation contract rather than changing 149 keys to nested objects or `{{name}}` syntax.
- Use **flat JSON keys**, `keySeparator: false`, `nsSeparator: false`, namespace `translation`, `returnEmptyString: false`, and i18next interpolation `{ prefix: "{", suffix: "}", escapeValue: false, skipOnVariables: true }`. React escapes text; do not pre-escape translations or introduce `dangerouslySetInnerHTML`/`Trans` markup.
- Export `DefaultLocaleResources` as a **type-only** import of `@site/locales/vi.json` from `src/platform/site.ts`. `MessageKey = keyof DefaultLocaleResources`; augment i18next `CustomTypeOptions.resources.translation` with that type. Retain `messageKeys` as the exhaustive runtime interface-key inventory and `defineMessages()` as its strict validator, and test equality between that inventory and JSON keys. No unchecked `t(key as any)` escape hatch.
- Keep `t(key, values?)` for imperative compatibility; add `useSiteTranslation()` for React callers. React code must use the hook so EN/VN navigation cannot leave cached components in the previous language. Stop constructing localized exports at module import time (`src/lib/seo.ts::seoSite`, header navigation arrays, etc.); use functions at the point of use.
- Remove the eager runtime `messages` export from `src/platform/site.ts`; expose lazy loaders there instead. The JSON type import emits no JS. `scripts/site-html.mjs` reads the default JSON directly for the **server/build** snapshot; it does not initialize the browser's i18next singleton.
- To satisfy **one active JSON payload**, resolve empty EN values to VI **at build/dev-transform time**, not by eagerly shipping VI and EN to every browser. A small generic Vite plugin validates resources and transforms each locale JSON into its effective dictionary. VN requests only VI; EN requests only its resolved EN dictionary (which necessarily contains fallback text). Set runtime `fallbackLng: false`; fallback has already been materialized. Source EN JSON stays empty where translation is deferred.
- Use `import.meta.glob("@site/locales/*.json")` **without eager loading** in `site.ts`, keyed by filename; filter through `site.locales`. This avoids a literal EN import that would fail for the one-locale fixture. Do not add a second locale registry to each brand.
- Locale is a runtime-validated string from configured locales, not a hard-coded `"vi" | "en"` everywhere. The site's default locale is unprefixed; explicitly prefixed `/vi` is rejected in PR 1, not made a duplicate route. Keep `VITE_ROUTER_BASEPATH` for existing deployment mounts, including `/~vhplasti`.
- Public route files are renamed under `{-$locale}`; `/admin`, `/api-test`, API/static assets and their links remain siblings/outside that branch. `/en/admin` and `/en/api-test` return public 404s, never strip the prefix into a privileged/diagnostic destination.
- Production is an empty CSR shell with server-injected SEO, not body SSR. The existing SEO resolver returns 404 for `/en`; therefore Task 7 includes a **minimal temporary transport adapter**: known EN public URLs get the current VN head/canonical plus `noindex, follow`, while missing URLs remain 404. Do not broaden this into PR 2. VN responses remain identical.

## File / responsibility map

| Unit                                                                 | Responsibility                                                               |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `site/locales/*.json`; blank fixture equivalents                     | Site-owned flat dictionaries; default JSON is the type schema                |
| `src/platform/site.ts`, `site-contract.ts`, `src/types/i18next.d.ts` | Only site-resource gateway, interface validation, typed i18next augmentation |
| `scripts/site-locales.mjs`, `scripts/site-locales-plugin.mjs`        | Pure parity/fallback resolution and generic Vite JSON transformation         |
| `src/lib/i18n.ts`, `messages.ts`, `use-site-translation.ts`          | Per-router lazy instance cache, legacy interpolation API, reactive hook      |
| `src/lib/locale-path.ts`, `components/localized-link.tsx`            | Pure URL policy, typed public destination mapping and anchor-preserving link |
| `src/routes/{-$locale}*.tsx`, `router.tsx`, `main.tsx`, `__root.tsx` | Optional public route branch, initialization, provider and document language |
| `backend/src/seo/foundation-locale.ts`, existing SEO entry points    | Temporary noindex transport support, not bilingual SEO generation            |
| Existing test suites + `scripts/i18n-visual.mjs`                     | Type, dictionary, routing, network, markup, visual and blank-site gates      |

### Task 1: Freeze the Vietnamese baseline before changing runtime behavior

**Files:**

- Create: `scripts/i18n-visual.mjs`, `scripts/i18n-visual.test.mjs`.
- Create: `site/tests/i18n-vn-output.test.tsx`, `site/tests/fixtures/vn-output.json` (committed deterministic VI strings/markup fixture; no live data).
- Read: `docs/build-and-deploy.md`, `scripts/seo-evidence.mjs`, `tests/e2e/helpers/seo-server.mjs`.
- Evidence only: `/home/ubuntu/repos/seo-audit-artifacts/i18n/pr1/baseline/` (outside git).

**Interfaces:**

- `normalizeBuildIdentity(html: string, replacements: Record<string, string>): string` replaces only enumerated build identities, never arbitrary hashed-looking text.
- CLI: `node scripts/i18n-visual.mjs capture --base-url <url> --out <persistent-dir>` and `node scripts/i18n-visual.mjs compare --baseline <dir> --candidate <dir> --out <dir>`.
- Capture manifest records source SHA, DB/media fixture identity, Chrome hash, viewport, fonts/images settled, raw response HTML, rendered DOM, screenshots and pixel counts.

- [ ] **Write failing tests:** the comparator rejects one changed space, class, `href`, image attribute, heading node boundary, and a nonzero pixel diff; it tolerates only the explicit asset identity replacements.
- [ ] **Run RED:** `node --test scripts/i18n-visual.test.mjs` and `npx vitest run --config vitest.admin.config.ts site/tests/i18n-vn-output.test.tsx`; expect absent comparator/baseline assertions. Keep brand-specific assertions under `site/tests`, not the blank-site admin suite.
- [ ] **Implement:** capture immutable main fixtures first, using a separate detached main worktree and isolated test DB/media, not the perf branch. Exercise all 10 existing public route types at 412×823 and 1440×1000. For home/about/contact retain full rendered body DOM, not just screenshots. Include menus/search/gallery states and carousel frames at deterministic virtual times 0 and 5500 ms; do not alter app timers or motion. Freeze only host time/random fixture inputs, settle fonts/images, retain actual motion code. Commit the small deterministic string/markup fixture so CI unit tests do not depend on files outside the repository; full browser artifacts stay external.
- [ ] **Run GREEN:** the baseline self-comparison has zero DOM/head differences and zero changed pixels; intentional mutations are rejected. Save source identities and raw evidence. Use existing known balanced home transition errors only if reproduced and documented on main; no new allowlist.
- [ ] **Commit:** `test(i18n): capture Vietnamese output invariants` (stage only scripts/tests, not evidence or DB files).

### Task 2: Establish typed JSON resources and strict build-time parity

**Files:**

- Create: `site/locales/vi.json`, `site/locales/en.json`, `tests/fixtures/site-blank/locales/vi.json`.
- Create: `scripts/site-locales.mjs`, `scripts/site-locales.test.mjs`, `scripts/site-locales-plugin.mjs`, `scripts/site-locales-plugin.test.mjs`, `src/types/i18next.d.ts`.
- Modify: `package.json`, `package-lock.json`, `src/platform/site.ts`, `src/platform/site-contract.ts`, `scripts/site-html.mjs`, `scripts/site-html.test.mjs`, `scripts/seo-site.mjs`, `scripts/seo-site.test.mjs`, `vite.config.ts`, `vite.cpanel.config.ts`, `vitest.admin.config.ts`, `tsconfig.json`, `tests/fixtures/site-blank/tsconfig.json`.
- Temporarily retain: `site/messages/vi.ts`, `tests/fixtures/site-blank/messages/vi.ts` as JSON-backed compatibility adapters until Task 3 removes their callers.

**Interfaces:**

- `export type DefaultLocaleResources = typeof import("@site/locales/vi.json")["default"]` (only in `site.ts`); `export type MessageKey = keyof DefaultLocaleResources`; `export type Messages = Record<MessageKey, string>`.
- Preserve `messageKeys: readonly MessageKey[]` and `defineMessages(messages: Messages): Messages`; validate both missing and unexpected keys and string-only values at runtime.
- `loadLocaleResources(locale: string): Promise<Messages>` and `availableLocales: readonly string[]` from `src/platform/site.ts`; unknown/unconfigured locale rejects before import.
- Pure Node APIs: `validateLocaleResources(reference: Record<string,string>, candidate: unknown, locale: string): void`; `resolveLocaleResources(reference: Record<string,string>, candidate: Record<string,string>): Record<string,string>`; `readSiteLocales(siteDir: string, config: {defaultLocale: string; locales: string[]}): Promise<Record<string, Record<string,string>>>`.
- `siteLocalesPlugin(options?: {siteDir?: string}): import("vite").Plugin`; default/fallback payloads are compiled into each locale module, never imported into the browser entry.
- Existing `loadSiteMessages(siteDir?: string): Promise<Messages>` remains the server/build API and returns materialized **default** messages.
- During this task only, retain the old runtime `messages` export backed by the migrated VI JSON so existing imports still compile; remove it and both TS adapters in Task 3. Lazy-payload acceptance is measured after that removal, not against this transitional commit.

- [ ] **Write failing tests:** equality for all 149 old values; EN missing key, extra key, nested/non-string value and mismatched placeholder names fail with locale/key diagnostics. Empty EN values pass and resolve to exact VI. Default values must be nonempty. Test missing locale file, invalid JSON, an EN dictionary missing only a newly added page key, and blank site with no EN file. Assert i18next rejects `t("nav.typo")` with a `@ts-expect-error` compile fixture included by the existing tsconfig.
- [ ] **Run RED:** `node --test scripts/site-locales.test.mjs scripts/site-locales-plugin.test.mjs scripts/site-html.test.mjs scripts/seo-site.test.mjs`; expect missing JSON/tooling/old loader failures.
- [ ] **Implement:** install compatible current stable `i18next`/`react-i18next`, record exact resolved versions in the lockfile, and enable `resolveJsonModule`. Use the active-site alias for the type import, including the blank tsconfig. Augment `CustomTypeOptions` with `defaultNS: "translation"`, `resources: {translation: DefaultLocaleResources}`, `returnNull: false`, and strict key checking supported by the selected version. Keep flat dotted keys literal.
- [ ] **Implement resource migration:** copy old VI values exactly; replace TS template expressions using `site.name`/`shortName` with reserved `{siteName}`/`{siteShortName}` tokens. Resolve those constants from the active site's config identically for build and browser resources; preserve other placeholders. Mirror EN keys with empty values except a small foundation smoke value such as `nav.home: "Home"`; full translation is PR 3. Blank owns a complete core-key dictionary, not a BiBi import.
- [ ] **Implement compiler wiring:** validate parity/configured files in `loadSiteConfig()` so cPanel builds cannot skip it; validate against the canonical runtime key list too. The plugin's pre-JSON transform reads only configured files in the active `SITE_DIR`, fills empty nondefault values, resolves site constants and leaves source files untouched. Reuse it in production, dev and Vitest. Keep default `loadSiteMessages()` output identical so SEO snapshot bytes/content stay unchanged. Do not weaken site-boundary rules.
- [ ] **Run GREEN:** previous command, `node --test scripts/site-boundary.test.mjs`, `npx tsc --noEmit`, and `npx tsc --noEmit -p tests/fixtures/site-blank/tsconfig.json`; unknown keys and typo fixtures fail compilation when the expectation directive is removed. No runtime JSON import from `site-contract.ts` or type augmentation.
- [ ] **Commit:** `feat(i18n): add typed site JSON resources and strict parity validation`.

### Task 3: Add lazy i18next instances and a reactive translation facade

**Files:**

- Create: `src/lib/i18n.ts`, `src/lib/use-site-translation.ts`, `tests/admin/i18n-runtime.test.tsx`.
- Modify: `src/lib/messages.ts`, `src/lib/messages.test.ts`, `src/main.tsx`, `src/router.tsx`, `src/routes/__root.tsx`, `tests/admin/setup.ts`, `src/lib/seo.ts`, existing tests importing `seoSite`/`messages`.
- Remove: `site/messages/vi.ts`, `tests/fixtures/site-blank/messages/vi.ts`, and the runtime `messages` export from `site.ts` after migrating their consumers.

**Interfaces:**

- `type Values = Record<string, string | number>`; `type Translate = (key: MessageKey, values?: Values) => string`.
- `type LocaleCache = {get(locale: string): Promise<import("i18next").i18n>}`; `createLocaleCache(): LocaleCache`; one immutable-language instance per locale per router. Cache rejected imports only until rejection, then allow an explicit retry.
- `getRouter(options?: {history?: RouterHistory; localeCache?: LocaleCache; initialI18n?: import("i18next").i18n})` retains zero-argument compatibility. Root context accepts the cache and optional initialized bootstrap instance; root `beforeLoad` returns a nonoptional `i18n` instance, preparing the default only when bootstrap did not supply one. This wiring lands now so bootstrap and head consumers compile before the optional branch lands in Task 6.
- `translatorFor(instance: import("i18next").i18n): Translate`; `bindCompatibilityTranslator(translate: Translate): void`; existing `t(key: MessageKey, values?: Values): string` delegates to the committed browser instance. Keep `fill(text: string, values?: Values): string` behavior unchanged.
- `useSiteTranslation(): Translate` wraps `react-i18next` and the active provider, not a read of a mutable global language. Bootstrap initially binds the URL-selected instance before router import; admin/invalid routes select the default. Compatibility `t()` is browser-only: non-React work inside a loader/head must receive `translatorFor(context.i18n)` explicitly rather than rely on the last committed binding. Keep independent routers' translations in their contexts.
- Replace import-time `seoSite` with `getSeoSite(translate?: Translate): SeoSite` (default: compatibility `t`), evaluated after initialization. Define `RouteHead = ReturnType<typeof toRouteHead>`; build/server snapshot generation remains pure and independent of this browser facade.
- Existing head helpers gain a final optional translator, preserving all old calls: `staticHead(path: keyof SeoSite["staticPages"], products?: Product[], posts?: PostView[], page?: number, translate?: Translate): RouteHead`; `typeHead(typeId: string, products: Product[], translate?: Translate): RouteHead`; `productHead(product: Product, seo: Pick<PublicProductShape,"seo_title"|"seo_description"> | null, translate?: Translate): RouteHead`; `collectionHead(id: string, products: Product[], translate?: Translate): RouteHead`; `postHead(post: PostView, translate?: Translate): RouteHead`; `notFoundHead(path?: string, title?: string, translate?: Translate): RouteHead`. Route heads pass their context translator explicitly; VN defaults remain unchanged.

- [ ] **Write failing tests:** existing `fill()` tests plus `t()` unknown-value placeholders remain literal, repeated placeholders replace correctly, inserted `{brand}` is not recursively expanded, HTML-looking values remain unescaped strings until React escapes them, `count: 0` works, and empty EN resolves to VI. Render a component through two providers and verify independent dictionaries. A failed JSON fetch reaches a retryable error boundary, not empty strings/raw keys.
- [ ] **Run RED:** `npx vitest run --config vitest.admin.config.ts src/lib/messages.test.ts tests/admin/i18n-runtime.test.tsx`.
- [ ] **Implement:** configure each i18next instance exactly as decided above and preload its single effective dictionary with `initReactI18next`. Main creates the cache, initializes/binds the URL-selected instance, then passes that same cache into the dynamically imported router factory. Initialize before evaluating modules that call `t()`, rather than hiding uninitialized reads behind raw-key fallbacks. For EN boot, its resolved JSON supplies all fallback text; do not fetch VI as well. Shared test setup initializes default VI before test modules execute; individual EN tests inject their own cache/provider.
- [ ] **Implement reactivity:** migrate React `t()` consumers in `src/components`, public route components and `site/pages` to the hook without changing rendered markup; module-level arrays become locale-derived functions. Compatibility binding occurs only on a committed route, never during a prefetch. For heads/non-React work during navigation, use `translatorFor(context.i18n)` explicitly where needed, not the compatibility binding. Do not share mutable language state with the backend SEO renderer or between test routers.
- [ ] **Run GREEN:** same targeted command plus existing SEO/head/site tests. Assert imports do not access dictionaries before initialization, a stale promise cannot bind a previous locale, and changing provider updates memoized descendants without keying/remounting the whole page or resetting carousel state.
- [ ] **Commit:** `feat(i18n): introduce lazy per-router translations and reactive hooks`.

### Task 4: Extract home/about/contact copy without changing markup

**Files:**

- Modify: `site/pages/home.tsx`, `site/pages/about.tsx`, `site/pages/contact.tsx`, `site/locales/vi.json`, `site/locales/en.json`, `src/platform/site-contract.ts`, `tests/fixtures/site-blank/locales/vi.json`.
- Modify: `src/components/language-switcher.tsx`, relevant existing site tests.
- Create: `site/tests/i18n-page-copy.test.tsx`.

**Interfaces:**

- Extend `messageKeys` and the JSON schema with semantic flat keys under `homePage.*`, `aboutPage.*`, `contactPage.*`; array copy uses stable semantic identifiers, not the translated text as an ID.
- Page signatures stay `HomePage(props: HomePageProps)`, `AboutPage()`, `ContactPage()`; consume `useSiteTranslation(): Translate`.

- [ ] **Write failing tests:** baseline serialized JSX for all three pages, exact `SplitWords` strings and delay props, image alt/title strings, phone/email/map links, paragraph whitespace and explicit `<br>` boundaries. Compare all old 149 dictionary values after constant interpolation. Assert the English option remains noninteractive in both header and drawer.
- [ ] **Run RED:** `npx vitest run --config vitest.admin.config.ts site/tests/i18n-page-copy.test.tsx site/tests/i18n-vn-output.test.tsx`.
- [ ] **Implement:** extract every page-authored heading, description, button label, label/alt and copy inside data arrays. Keep the exact existing text chunks where JSX splits an italic accent/link across elements; do not concatenate a sentence into new markup. Leave intentional English slogans in VI JSON exactly as they already appear. Keep factual site configuration (phone/address/social URLs) in config, with dictionary labels/interpolated site values. Do not translate DB catalogue/blog content or catalogue quotes in this PR.
- [ ] **Implement switcher copy:** replace hard-coded labels with dictionary keys while preserving existing VN text, including the header's literal `Soon` versus the drawer's existing `language.soon` value. Filter choices through configured locales: the one-locale blank site must not offer EN or import it. It may show the URL's active language, but English has no activation handler and remains coming-soon through PR 1. Preserve the existing presentational elements/attributes on VN: do not add an `aria-disabled` attribute or wrapper that would break HTML equality. Test that pointer and keyboard cannot activate English. Do not enable language persistence.
- [ ] **Run GREEN:** same targeted command and locale-parity Node tests. Ensure blank's dictionary has all new keys, with its own neutral wording. The extraction must not add DOM wrappers or alter text-node topology.
- [ ] **Commit:** `refactor(i18n): move public page copy into site dictionaries`.

### Task 5: Define pure locale resolution and destination mapping

**Files:**

- Create: `src/lib/locale-path.ts`, `tests/admin/locale-path.test.ts`.

**Interfaces:**

- `resolveLocale(param: string | undefined, config: Pick<SiteConfig, "defaultLocale" | "locales">): string | null` returns default when omitted and null for unknown/explicit-default prefixes.
- `PublicTo = "/" | "/products" | "/products/$slug" | "/collections" | "/collections/$slug" | "/blog" | "/blog/$slug" | "/about" | "/contact"`.
- `PublicDestination = {to: Exclude<PublicTo, "/products/$slug" | "/collections/$slug" | "/blog/$slug">; params?: never} | {to: "/products/$slug" | "/collections/$slug" | "/blog/$slug"; params: {slug: string}}`.
- `publicLinkOptions(destination: PublicDestination, locale: string): LocalizedDestination`, where `LocalizedDestination` is a discriminated union of optional-segment `to` strings and corresponding params. Home uses `to: "/{-$locale}"`; other strings are `/{-$locale}` + `PublicTo`. Static branches require `params: {$locale: string | undefined}`; dynamic branches require `params: {$locale: string | undefined; slug: string}`. Default locale maps to undefined, never an empty string.
- `localizedHref(path: string, locale: string, basepath?: string): string` preserves queries/hashes and avoids duplicate prefixes. Nonpublic paths, external URLs, `tel:`, `mailto:`, hashes and media URLs remain unchanged. These are pure mappings; Task 6 checks the destination union against the generated router types.

- [ ] **Write failing tests:** configured versus unknown/explicit-default prefixes, one-locale rejection, idempotent EN prefixes, query/hash preservation, dynamic slugs, mount basepath independence, and public versus private/external/media destinations. Include negative type cases for missing slug params.
- [ ] **Run RED:** `npx vitest run --config vitest.admin.config.ts tests/admin/locale-path.test.ts`.
- [ ] **Implement:** resolve locale from configuration and map only known public destinations; do not change routes or existing links yet. Unsupported locale arguments reject rather than inventing URLs. Preserve exact default-language hrefs, including `/` rather than `/vi`.
- [ ] **Run GREEN:** same targeted test and `npx tsc --noEmit`; the pure helper is usable without importing a router or a dictionary.
- [ ] **Commit:** `feat(i18n): define locale resolution and public path policy`.

### Task 6: Activate the optional public branch and typed localized links atomically

**Files:**

- Create: `src/routes/{-$locale}.tsx`, `src/components/localized-link.tsx`, `tests/admin/localized-link.test.tsx`, `tests/admin/i18n-routing.test.tsx`.
- Rename public leaves: `index.tsx`, `about.tsx`, `contact.tsx`, `products.index.tsx`, `products.$slug.tsx`, `collections.index.tsx`, `collections.$slug.tsx`, `blog.index.tsx`, `blog.$slug.tsx` to their `{-$locale}.<original>` filenames under `src/routes/`.
- Modify: `src/router.tsx`, `src/routes/__root.tsx`, `src/routeTree.gen.ts` (generator only), route-import tests. Route IDs and typed link call sites change in the same commit so no intermediate commit has broken route types.
- Modify: `src/lib/locale-path.ts`, `src/components/quick-search.tsx`, `site-header.tsx`, `site-footer.tsx`, `catalogue-card.tsx`, `product-contact-bar.tsx`, `src/components/ui/simple-breadcrumb.tsx`, `site/pages/home.tsx`, `site/pages/about.tsx`, renamed public leaves and `src/routes/__root.tsx` error/not-found links. Paths without a prefix in this list are under `src/components/`.

**Interfaces:**

- Consume `resolveLocale`, `publicLinkOptions`, `PublicDestination`, `LocalizedDestination`, and `localizedHref` from Task 5; verify each mapped destination against generated TanStack route types.
- Parent `beforeLoad` returns `{locale: string; i18n: import("i18next").i18n}` after `context.localeCache.get(locale)`; extend root context with `localeCache: LocaleCache` alongside its existing query client.
- Retain `getRouter(options?: {history?: RouterHistory; localeCache?: LocaleCache; initialI18n?: import("i18next").i18n})` from Task 3; tests inject isolated caches and memory history. Public parent context overrides the bootstrap/root instance with the matched locale.
- `LocalizedLink(props: PublicDestination & Omit<React.ComponentProps<typeof Link>, "to" | "params" | "from">): React.ReactElement`; render exactly one TanStack `<Link>`/anchor, forwarding existing props/ref behavior as needed. No unsafe cast that makes missing slug params compile.
- Use DOM-free providers for the optional layout and root floating contact/error UI; retain a default-language provider for admin. Update document language from the committed locale only.

- [ ] **Write failing tests:** all nine public route patterns match with/without EN; `/products/notebooks` remains type-first; `/en` is home; unknown/default prefixes and prefixed admin/diagnostics are 404s. EN header/footer/cards/breadcrumbs/related/next/search/error links stay EN; VN links are byte-identical. Test mount basepath independently, and all path exclusions from Task 5 through real rendered links.
- [ ] **Run RED:** `npx vitest run --config vitest.admin.config.ts tests/admin/localized-link.test.tsx tests/admin/i18n-routing.test.tsx`.
- [ ] **Implement routes:** rename only listed public leaves, update `createFileRoute` IDs, and regenerate using the existing Vite/TanStack generator. Await instance preparation in parent `beforeLoad`; keep API loader order, head defaults, errors, and motion wrappers. Preserve `VITE_ROUTER_BASEPATH`. Leave DB `tx()` selection for later PRs.
- [ ] **Implement links:** pass optional locale params explicitly via the typed helper and retain TanStack preload/view transitions. Replace public links/imperative destinations only; admin/diagnostics stay stock. Register the router type if required so missing-slug/unknown-route negative type fixtures genuinely fail. No whole-page locale key/remount.
- [ ] **Implement race safety:** prefetch prepares resources but does not change the visible provider/compatibility binding. Bind compatibility only after committed resolution; test slow aborted EN → VN → late EN completion and two independent router contexts. Route heads receive their own translator explicitly. Never change a global instance's language in `beforeLoad`.
- [ ] **Run GREEN:** same tests plus `npx tsc --noEmit`; assert prop/ref/aria/search/hash forwarding and no added anchors/wrappers. Verify Back/Forward, root fallbacks and no `$locale` on private routes. Audit remaining public raw links/navigation.
- [ ] **Commit:** `feat(i18n): activate optional public locale routes and localized links`.

### Task 7: Make direct EN entry work through the existing SEO transport safely

**Files:**

- Create: `backend/src/seo/foundation-locale.ts`, `backend/test/seo-foundation-locale.test.mjs`.
- Modify: `backend/src/seo/routes.ts`, `backend/src/seo/model.ts` (optional snapshot field only), `scripts/seo-site.mjs`, `src/lib/seo.ts`, route head callers where required.
- Test: existing backend SEO HTTP tests, `tests/admin/seo-head.test.tsx` and new targeted cases.

**Interfaces:**

- Add optional `foundationLocales?: {defaultLocale: string; locales: string[]}` to `SeoSite`; omitted means exact legacy behavior for old snapshots/tests.
- `resolveFoundationPath(path: string, config: {defaultLocale: string; locales: string[]}): {locale: string; path: string; prefixed: boolean} | null`; parse on complete decoded segments, preserve the original query for existing resolution, and reject encoded slash/backslash/invalid or repeated prefixes.
- `withFoundationNoindex(head: HeadModel, prefixed: boolean): HeadModel` returns the original model when unprefixed and replaces/adds robots `noindex, follow` when prefixed, preserving existing canonical/head content. Equivalent browser helper receives its route-head representation.

- [ ] **Write failing tests:** GET/HEAD `/en`, `/en/products/notebooks`, product/collection/blog detail and `/en/about` return the same successful transport status as their valid VN counterpart; missing EN slug stays 404/noindex. `/en/admin`, `/en/api-test`, `/en/api`, `/fr/products`, `/vi/products`, `/en/en/products`, malformed escapes and encoded path separators never reach admin/API or resolve as valid public pages. Default GET/HEAD head/status/HTML are unchanged.
- [ ] **Run RED:** `npm --prefix backend run build && node --test backend/test/seo-foundation-locale.test.mjs` and focused client head tests.
- [ ] **Implement:** snapshot only configured locale codes; the backend adapter strips **one supported nondefault public prefix** before invoking the existing resolver, then uses the existing VN model plus temporary noindex. No alternate sitemap entries, translated canonical generation, EN SQL, or ops changes. Unknown/malformed/prefixed private routes use the existing missing-page result. Preserve request budgets and original method handling.
- [ ] **Implement client parity:** retain the same temporary noindex and unprefixed canonical on direct and CSR EN visits; VN model remains unchanged. Update HTML `lang` in the browser to the actual committed UI language, but server-side EN head/HTML language localization is explicitly deferred to PR 2. Document this temporary state so PR 2 removes the guard only when its SEO tests pass. Do not overwrite article not-found noindex behavior.
- [ ] **Run GREEN:** previous backend command, existing SEO HTTP/parity tests and targeted client tests. Curl the local production-like server for known/missing/prefixed-private routes, both GET and HEAD; prove no request depends on a Vite history fallback that bypasses SEO.
- [ ] **Commit:** `fix(i18n): support guarded locale entry through SEO transport`.

### Task 8: Integrate blank-site, scaffolding and payload isolation gates

**Files:**

- Modify: `scripts/new-site.test.mjs`, `scripts/site-html.test.mjs`, `scripts/site-boundary.test.mjs` (add coverage only), `docs/new-site.md`, relevant blank-site/site tests.
- Create: `scripts/site-locales-bundle.test.mjs`.
- Reuse: `tests/fixtures/site-blank/locales/vi.json`, `siteLocalesPlugin()` and the existing production-like artifact build.

**Interfaces:**

- `node --test scripts/site-locales-bundle.test.mjs` always tests manifest traversal using hermetic valid/invalid build fixtures; it requires no preexisting artifact. With `I18N_BUILD_DIR=<candidate-build-dir>`, also inspect the real Vite manifest/static import closure, failing on eager EN/default JSON duplication or missing async dictionary chunks. Supply this variable explicitly in the real-build verification step.
- `loadSiteConfig()` now requires `locales/<defaultLocale>.json` plus each configured locale, not `messages/vi.ts` or an unconditional `en.json`. One locale is sufficient; default remains unprefixed.
- The existing backend stage automatically discovers `scripts/*.test.mjs`; do not add duplicate discovery or require `I18N_BUILD_DIR` for an ordinary `npm run check`. Only the browser suite registration in Task 9 needs check-runner changes.

- [ ] **Write failing tests:** new-site scaffolding copies just blank VI JSON and builds; no EN import is resolved; parity failure is fatal in a build that skips TypeScript. Manifest traversal of entry/static imports excludes EN JSON; browser VN requests never include EN. For EN, only its effective dictionary is fetched, including fallback text without a VI request. Boundary violations for a direct locale import outside `site.ts` remain rejected.
- [ ] **Run RED:** `node --test scripts/new-site.test.mjs scripts/site-boundary.test.mjs scripts/site-locales-bundle.test.mjs` against a deliberately eager/missing-locale fixture.
- [ ] **Implement:** adjust scaffold/contract tests and docs for the JSON contract, keep `siteImportFiles` restrictions unchanged, and use the configured directory for all build/dev/test loaders. Keep JSON outside `public/`; Vite emits lazy hashed modules, not duplicate raw downloads. Record entry/static-closure gzip sizes main → candidate; expected overhead is i18next/react-i18next plus measured glue, **not an EN payload or two copies of VN**. Do not fabricate a fixed byte budget without a baseline.
- [ ] **Run GREEN:** targeted Node tests, `node scripts/check.mjs blank-site` and normal candidate build. Inspect real network requests on `/`, `/products`, `/en`, then VN → EN → VN; assert dictionary request counts and no locale fetch caused by hover switches. Resource preload may fetch a dictionary but must not mutate the visible locale; distinguish intentional route prefetch from ordinary VN startup in assertions.
- [ ] **Commit:** `test(i18n): enforce single-locale builds and lazy resource isolation`.

### Task 9: Close the VN identity and route-regression gates

**Files:**

- Create: `tests/e2e/i18n.spec.mjs`; modify `scripts/check.mjs`, `scripts/check-stages.test.mjs` to register `i18n` alongside existing suites.
- Finalize: `site/tests/i18n-vn-output.test.tsx`, `site/tests/i18n-page-copy.test.tsx`, `scripts/i18n-visual.mjs`.
- Evidence only: `/home/ubuntu/repos/seo-audit-artifacts/i18n/pr1/candidate/`, `comparison/`, `bundle/`.

**Interfaces:**

- `node scripts/check.mjs e2e i18n` uses the existing isolated DB/media/artifact lifecycle, not a live site.
- Evidence manifest must pair main/candidate route, viewport, DOM/head hashes, changed-pixel count, resource requests, class/geometry equality and initial/interaction states.

- [ ] **Write failing tests:** direct EN and CSR navigation exercise the resolved dictionary, blank rejects EN, browser Back/Forward restores the right dictionary/links, failed loads retain a usable error/retry path, and English remains disabled. Include click/search/menu/gallery states and the race inputs named in Review Focus.
- [ ] **Run RED:** `node scripts/check.mjs e2e i18n` before implementation completion; verify each assertion fails for its intended broken behavior rather than merely checking that the page loaded.
- [ ] **Implement missing integration only:** finish uncovered public link/hook migrations. Do not loosen identity assertions, change effects to stabilize screenshots, or solve deferred DB/date/SEO translation work. Fix discrepancies at their owner task; keep raw failed evidence.
- [ ] **Run GREEN:** `node scripts/check.mjs e2e i18n`; run the visual capture/compare CLI from Task 1 against the candidate artifact with the exact baseline fixture/browser. Require **zero changed pixels** for paired VN states, exact rendered DOM and SSR-head equality, and raw HTML equality after the declared identity-only substitution. Include all 10 route types, mobile/desktop; show direct EN home/about/contact screenshots as functional evidence, not approved translations.
- [ ] **Run the required final gates once on the final inputs:** `npm run check`; `node scripts/check.mjs blank-site`. Also run `node --test scripts/site-boundary.test.mjs scripts/site-locales.test.mjs scripts/site-locales-plugin.test.mjs` if not covered by the full check. Report failures verbatim and do not claim a visual pass from DOM/build output.
- [ ] **Review and commit:** inspect `git diff --check`, all changed files and generated route IDs; confirm no ops/CI/perf-branch changes. Commit `test(i18n): verify locale routing and Vietnamese output parity`. Do not commit screenshots/DBs/secrets. Stop before merge if the VN identity gate fails.

## PR 1 acceptance / handoff

- [ ] Default URLs, visible copy, rendered markup, head metadata, effects and timed interaction states retain the recorded VN baseline.
- [ ] `/en` public deep links return usable 200 shells and render the active effective dictionary; missing/private-prefixed URLs stay 404. EN remains noindex with temporary VN canonicals until PR 2.
- [ ] Resources and `CustomTypeOptions` are site-owned and typed; missing **or extra** EN keys fail both tests and production-like builds. English empty-value fallback is exercised without importing a second browser dictionary.
- [ ] Public links preserve locale, admin/diagnostic/external links do not; no cookies or browser-language detection; optional segment does not replace the deployment basepath.
- [ ] Blank site builds/tests with only VI. English selector stays disabled. Record bundle/network evidence, VN HTML/DOM/pixel comparisons, final check output and anything unverified.
- [ ] PR 2 receives the temporary transport/noindex seam and owns replacing it with real localized heads/HTML, alternates/sitemap/blog exceptions and EN SEO fields. PR 3 owns full translations, DB-content display/locale formatting integration, the Vietnamese-content notice on EN blog pages, Minh's VN|EN review table and enabling the selector. No claim of completed bilingual SEO or approved English copy in PR 1.

**Execution recommendation:** use subagent-driven development with sequential gates: resource/type contracts → runtime → routing/links → transport → visual verification. These interfaces are tightly coupled; parallelize only independent test preparation after their producer contracts are committed. This planning commit authorizes no implementation, push, PR creation or deployment.
