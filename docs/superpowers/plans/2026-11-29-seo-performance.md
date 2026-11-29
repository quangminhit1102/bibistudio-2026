# SEO and Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver server-visible SEO and an evidence-gated path to every Lighthouse category above 95 across the ten public page types on mobile and desktop, without unapproved visual or effect changes.

**Architecture:** PR 1 decorates the existing built CSR shell through the current Passenger Node application using DB-authoritative route resolution and shared pure head builders; a host dispatch proof gates routing activation. PR 2 prepares four independent loading/media exceptions, promotes each only after Minh approves its screenshot/video evidence, and repeats the full audit. Separate SEO, sanitizer, delivery and media modules stay independently testable inside this one requested two-PR plan.

**Tech Stack:** Node24, TypeScript, Express5/CommonJS backend, MariaDB, React/TanStack Router/Vite CSR, native node:test, Vitest, Playwright, LiteSpeed/Passenger; pinned Lighthouse 13.6.0. PR 2 adds build-only Sharp; no runtime image service.

**Spec:** docs/superpowers/specs/2026-11-29-seo-server-head-design.md

## Global Constraints

- Target: every Lighthouse category >95 on mobile AND desktop for every public page type (the 10 measured).
- PR 1 changes nothing visible, including loading frames and every existing effect's behavior and timing.
- PR 2's four exceptions are preparation permission only; each requires before/after screenshots/video and Minh's explicit approval before inclusion in the deliverable.
- Hero slides, Parallax, ScrollExpand, SplitWords, Tilt, FilmStrip, Magnifier, Reveal and transitions remain unchanged; only the explicitly approved first-load image/font exceptions may change loading effects.
- No body summary, hidden text or noscript crawler content; server injection is head-only.
- Preserve authentication/RBAC, private routes, analytics consent/events, products.reserved, order reservations, deployment gates and rollback.
- Keep branding and localized copy in site/, respect SITE_DIR and the blank-site build; no new database migration.
- Public DB data is authoritative; never resurrect unpublished content from bundled fallback.
- On DB failure/timeout, HTML returns the unchanged plain shell with HTTP 200, without noindex; missing content returns HTTP 404.
- Node24 Passenger on cPanel/LiteSpeed remains the hosting platform; no public deployment without owner approval.

## Review Focus

1. Encoded/traversal paths, spoofed Host and API/private requests must never leak files, redirect to attacker origins or receive HTML instead of JSON (Tasks 2, 3, 7).
2. Empty/unavailable DB and unpublished/type-collision data must distinguish outage shell 200 from real 404, never resurrecting bundled records (Tasks 2, 3, 5).
3. Old workers/tabs and A→B→A rollback must keep matching shell/config/assets and never silently skip the hash-pinned tool bootstrap (Task 7).
4. Slow/cached images/fonts and navigation during initial mount must retain PR 1 effect sequence and one current head; PR 2 differences need per-item approval (Tasks 4, 8, 11–15).
5. Synthetic/UUID media, malicious rich HTML and absent/blocked map assets must preserve sanitation/accessible content without premature external requests (Tasks 6, 14).

---

## Execution rules and file map

Read the spec, docs/build-and-deploy.md and AGENTS.md first. This document is a plan, not authorization to implement or deploy. Once approved, open the PR before local testing per the session workflow; do not create a PR during this documentation task. Branch PR 2 from accepted PR 1. Use existing DB/browser setup from scripts/check.mjs; no new production credentials, schema or broad SSH access.

New files, grouped by responsibility:

- backend/src/seo/model.ts: browser-safe site/page/head DTOs and builder; no Node/React/site imports.
- backend/src/seo/resolve.ts: public DB route lookup; backend/src/seo/render.ts: escaped head-only shell decorator; backend/src/seo/routes.ts: Express HTML endpoints and error/HEAD policies.
- backend/src/seo/sitemap.ts: keyset enumeration/XML/index; scripts/seo-site.mjs: site snapshot generation.
- src/lib/seo-handoff.ts: remove only marked SSR tags; frontend wrappers stay in src/lib/seo.ts. tests/e2e/helpers/seo-server.mjs serves the built artifact plus existing runtime/DB with a local equivalent of public dispatch; it is not hosting proof.
- backend/test/seo-{head,resolve,http,sitemap}.test.mjs; backend/test/helpers/seo.mjs; scripts/seo-site.test.mjs; tests/admin/seo-{head,handoff}.test.tsx; tests/e2e/seo.spec.mjs.
- scripts/seo-host-proof.mjs and scripts/seo-host-proof.test.mjs: validated actual-host receipt; scripts/seo-routing.test.mjs: local rewrites/redirect coverage.
- scripts/seo-evidence.mjs, scripts/seo-evidence.test.mjs, scripts/seo-lighthouse.mjs, scripts/seo-lighthouse.test.mjs; tests/e2e/seo-parity.spec.mjs; docs/superpowers/reports/2026-11-29-seo-pr1.md.
- PR 2 only: scripts/responsive-images.mjs and test; site/performance.config.ts; site/assets/maps/studio-map.webp (licensed owner-approved asset); src/components/click-to-load-map.tsx and test; site/tests/performance.test.tsx; docs/superpowers/reports/2026-11-29-seo-pr2.md.

Existing files that will change by owner task:

- scripts/build.mjs, scripts/site-html.mjs, vite.cpanel.config.ts, backend/src/app.ts, backend/src/server.ts, ops/passenger/app.cjs, ops/deploy.cjs, ops/frontend.htaccess.template, public/.htaccess, public/robots.txt, docs/build-and-deploy.md (Tasks 1, 3, 5, 7; delivery changes conditional Task 9).
- src/lib/seo.ts, src/lib/content-seo.ts, src/routes/{__root,index,products.index,products.$slug,collections.index,collections.$slug,blog.index,blog.$slug,about,contact}.tsx, src/main.tsx (Task 4; Task 11 head-only image hints).
- src/features/admin/content/rich-content.ts, src/lib/content-html.ts, tests/admin/{editor-content,article-render}.test.ts (Task 6).
- scripts/check.mjs, package.json/package-lock.json (register new checks and pin dev tools only); .github/workflows/ci.yml only if existing check stages cannot run the new tests within their limits (Tasks 8–10, no unrelated CI edits).
- site/site.config.ts, src/platform/site-contract.ts, src/platform/site.ts, tests/fixtures/site-blank/site.config.ts, site/pages/{home,about,contact}.tsx, src/components/{site-footer,product-gallery}.tsx, src/components/ui/lazy-image.tsx, src/components/brand/hero-slides.tsx, src/routes/{blog.index,blog.$slug,collections.index,collections.$slug}.tsx (PR 2 item-specific changes, not blanket permission).
- Any new site config/message contract also updates tests/fixtures/site-blank, scripts/new-site.mjs and docs/new-site.md in the same task. No branding literals in core.

## PR 1 — unchanged visible UI

### Task 1: Shared pure head model and build-time site snapshot

**Files:** Create backend/src/seo/model.ts, backend/test/seo-head.test.mjs, scripts/seo-site.mjs, scripts/seo-site.test.mjs. Modify scripts/build.mjs and scripts/site-html.mjs for snapshot packaging; src/platform/site-contract.ts only for optional seo.googleSiteVerification; scripts/generate-content-seed.mjs only to export an image-override extractor reusing its existing static AST helpers.
**Interfaces:** Produces the model contract below; scripts/seo-site.mjs exports makeSeoSite(siteConfig, messages, imageOverrides): SeoSite. Build writes backend/seo-site.json alongside compiled backend, using loadSiteConfig(SITE_DIR), existing localized keys and bundled image overrides. No absolute developer paths or new body copy. loadSiteMessages(siteDir): Promise<Messages> in scripts/site-html.mjs validates and returns the same messages already checked by loadSiteConfig. writeSeoSite({ siteDir, outputFile, rootDir }): Promise<SeoSite> in scripts/seo-site.mjs packages directly to the chosen bundle output; rootDir defaults to the repository root and siteDir to SITE_DIR or site/. Include titleSuffix and default-language messages in SeoSite for Task 2 dynamic metadata; notFound.description uses site.seo.description.

#### Task 1 model contract

Task 1 owns these exports in backend/src/seo/model.ts:

- StaticPath = "/" | "/products" | "/collections" | "/blog" | "/about" | "/contact".
- SeoSite = { origin: string; name: string; description: string; locale: string; titleSuffix: string; messages: Record<string, string>; logo?: string; contactPoint?: Record<string, string | string[]>; sameAs?: string[]; googleSiteVerification?: string; staticPages: Record<StaticPath, { title: string; description: string }>; notFound: { title: string; description: string }; imageOverrides: Record<string, string> }. Override keys are product:<slug>, article:<slug>, collection:<slug>.
- SeoPage = { kind: "home" | "products" | "productType" | "product" | "collections" | "collection" | "blog" | "article" | "about" | "contact" | "notFound"; path: string; title: string; description: string; image?: string; breadcrumbs: { name: string; url: string }[]; items?: { name: string; url: string }[]; product?: { name: string; sku?: string; category?: string; images: string[]; description: string }; article?: { headline: string; datePublished?: string; dateModified?: string; author?: string }; updatedAt?: string }.
- HeadModel = { title: string; canonical: string; meta: { name?: string; property?: string; content: string }[]; jsonLd: Record<string, unknown>[] }.
- buildSeoHead(site: SeoSite, page: SeoPage): HeadModel.
  No Offers/prices/InStock are inferred. Model paths are encoded relative URLs; absolute URLs use only site.origin.

- [ ] **Step 1: Write failing tests** named canonical-and-truthful-schemas, escapes-untrusted-metadata and site-snapshot-follows-SITE_DIR. For neutral test origin https://example.test and product /products/a assert:

  ```javascript
  assert.equal(head.canonical, "https://example.test/products/a");
  assert.equal(head.jsonLd.find((x) => x["@type"] === "Product").offers, undefined);
  assert.equal(head.jsonLd.filter((x) => x["@type"] === "Organization").length, 1);
  assert.equal(snapshot.staticPages["/about"].title, messages["about.title"]);
  ```

  The model retains raw title/description strings and structured JSON objects; HTML/JSON-LD script escaping belongs to Task 3, avoiding double-escaping in the client. In Task 1 escapes-untrusted-metadata asserts no active parsing, URL-scheme validation and raw data preservation, not a renderer that has not been built. Test all ten kinds, missing image/author/date, empty descriptions, canonical page=1 vs page=2 and malicious title/URL values; retain existing fallback metadata behavior. Static keys are home.title/home.description, products.metaTitle/products.metaDescription, collections.metaTitle/collections.metaDescription, blog.metaTitle/blog.metaDescription, about.title/about.description, contact.title/contact.description; notFound.metaTitle supplies the 404 title. Assert configured contactPoint/sameAs/category survive and optional verification emits one google-site-verification meta only when configured. Test namespaced override collisions.

- [ ] **Step 2: Run red:** npm --prefix backend run build && node --test backend/test/seo-head.test.mjs scripts/seo-site.test.mjs. Expect missing-module/export assertions to fail, not unrelated DB setup errors.
- [ ] **Step 3: Implement** the exact interfaces above; normalize relative images to absolute URLs and build Organization/WebSite/Product/BreadcrumbList/Article/CollectionPage/ItemList as specified. Snapshot both default/blank sites without importing TSX into Node; map current content-adapter imagery, not new assets.
- [ ] **Step 4: Run green:** repeat Step 2; all tests pass. node scripts/check.mjs blank-site also succeeds after dependencies are installed.
- [ ] **Step 5: Commit:** git add backend/src/seo/model.ts backend/test/seo-head.test.mjs scripts/seo-site.mjs scripts/seo-site.test.mjs scripts/build.mjs scripts/site-html.mjs src/platform/site-contract.ts scripts/generate-content-seed.mjs && git commit -m "feat: add shared SEO head model and site snapshot".

### Task 2: DB-authoritative public route resolution

**Files:** Create backend/src/seo/resolve.ts, backend/test/seo-resolve.test.mjs, backend/test/helpers/seo.mjs. Modify backend/src/seo/model.ts and backend/test/seo-head.test.mjs only for the approved blog-only canonical pagination rule. Reuse backend/src/content/public-service.ts without altering its public API/fallback behavior.
**Interfaces:** Consumes Task 1 DTOs; exports resolveSeoPage(pool: Pool, requestPath: string, site: SeoSite, clock: Clock): Promise<SeoPage | null>. Throws DB errors; null means missing/inactive/unpublished. Test helper createSeoFixture(t, { productCount?: number, postCount?: number }): Promise<{ pool: Pool; site: SeoSite; clock: Clock }> wraps existing auth fixture/migrations and deterministic public content seeds.

- [ ] **Step 1: Write failing tests** for all ten routes; seed colliding product/type slugs, inactive records, draft/future/due posts, empty DB and fallback-only slugs. Pin type-code versus slug and actual listing behavior: ignore page for products/types/collections; products index describes the first 12 newest, type/collection pages all matches. Only blog paginates at 9 posts; clamp invalid/out-of-range blog pages like the current route/paginate():

  ```javascript
  assert.equal(
    (await resolveSeoPage(pool, "/products/collision", site, clock)).kind,
    "productType",
  );
  assert.equal(await resolveSeoPage(pool, "/blog/draft", site, clock), null);
  assert.equal(await resolveSeoPage(pool, "/products/bundled-only", site, clock), null);
  ```

  Assert unknown paths return null; static routes exist with empty DB; reject malformed escapes, dot traversal, encoded slash/backslash and external URL inputs. DB rejection remains a rejection, not null. Canonical removes tracking parameters and preserves normalized page only for blog. Invalid paths return null before querying the DB. If a rejected raw path reaches the later HTTP 404 branch, that branch must still render its 404 shell, not call the canonical builder on the invalid path and become a 500; malformed-request 400 handling remains Task 3's separate boundary check.

- [ ] **Step 2: Run red:** npm --prefix backend run build && node --test backend/test/seo-resolve.test.mjs with the existing BIBI_TEST_DB_* fixture environment. Expect absent resolver failure.
- [ ] **Step 3: Implement** resolver through existing published/active service predicates; no imported src/data fallback and no mutation. Build DTOs with the snapshot override map and localized templates; use safe parameterized lookups.
- [ ] **Step 4: Run green:** Step 2 plus backend/test/content-public-http.test.mjs; expect all pass and unchanged public JSON.
- [ ] **Step 5: Commit:** git add backend/src/seo/resolve.ts backend/test/seo-resolve.test.mjs backend/test/helpers/seo.mjs backend/src/seo/model.ts backend/test/seo-head.test.mjs && git commit -m "feat: resolve public SEO routes from authoritative content".

### Task 3: Escaped head-only renderer and HTTP contract

**Files:** Create backend/src/seo/{render,routes}.ts, backend/test/seo-http.test.mjs. Modify backend/src/app.ts. Existing backend/src/server.ts already forwards AppOptions; cover that startServer path rather than add redundant wiring.
**Interfaces:** renderSeoShell(shell: string, head: HeadModel): string; seoRoutes({ pool, site, shell, clock }: { pool?: Pool; site: SeoSite; shell: string; clock?: Clock }): Router. Optional pool explicitly supports the required no-DB outage fallback; optional clock defaults to systemClock and preserves AppOptions.clock. Add AppOptions.seo?: { shell: string; site: SeoSite }. Mount GET/HEAD /api/seo/render?path=<encoded-original-relative-URL> before API Helmet; do not accept arbitrary template filenames. Missing DB in an enabled renderer is an outage, not missing content.

- [ ] **Step 1: Write failing HTTP tests** using native fetch/local createApp server. Extract original body and assert strict equality after injection, one title/canonical/description, marked JSON-LD, text/html charset, no-store and current HTML-compatible security headers. Include malicious title containing closing script:

  ```javascript
  assert.equal(bodyOf(rendered), bodyOf(shell));
  assert.equal(rendered.includes("</script><script>alert(1)</script>"), false);
  assert.equal(missing.status, 404);
  assert.equal(outage.status, 200);
  assert.equal(outage.body, shell);
  assert.equal(headResponse.body, "");
  ```

  Cover escaped query/Unicode, spoofed Host/forwarded origin, SQL timeout, no DB, empty DB, malformed path 400, GET/HEAD agreement, API JSON404 and unchanged /api/version. Carried reviewer item: traversal/invalid paths classified as missing must still produce the 404 shell, never a 500 or outage 200; the 404 model must use a safe canonical fallback if its raw path is rejected. 404 includes marked noindex; outage must not.

- [ ] **Step 2: Run red:** npm --prefix backend run build && node --test backend/test/seo-http.test.mjs. Expect route/renderer failures.
- [ ] **Step 3: Implement** exact interfaces, replace only base SEO tags inside head, retain all existing non-SEO bytes, mark data-seo="ssr". No header/CSP weakening on API routes. Bound DB query failure with existing pool/query timeout policy; return plain shell on failure, log only safe identifiers.
- [ ] **Step 4: Run green:** Step 2 plus backend/test/content-public-http.test.mjs. All pass; compare built shell against fixture byte boundaries.
- [ ] **Step 5: Commit:** git add backend/src/seo/render.ts backend/src/seo/routes.ts backend/test/seo-http.test.mjs backend/src/app.ts && git commit -m "feat: serve route-specific head in unchanged CSR shell".

### Task 4: Client head handoff and shared route head adapters

**Files:** Create src/lib/seo-handoff.ts, tests/admin/seo-handoff.test.tsx, tests/admin/seo-head.test.tsx, tests/e2e/seo.spec.mjs, tests/e2e/helpers/seo-server.mjs. Modify src/main.tsx, src/lib/seo.ts and the route head files listed in the file map.
**Interfaces:** removeServerSeoTags(doc: Document): void in seo-handoff.ts; toRouteHead(head: HeadModel): { meta: Record<string, string>[]; links: { rel: string; href: string }[]; scripts: { type: string; children: string }[] } in src/lib/seo.ts. Frontend normalizes existing loader data to Task 1 SeoPage; component bodies and loader/fallback behavior stay unchanged. Test helper startSeoArtifactServer({ artifactDir: string, dbEnv: Record<string, string>, port?: number }): Promise<{ baseUrl: string; close(): Promise<void> }> uses createRuntime, Task 3's app and static artifact assets; public paths dispatch to the renderer, never Vite's fallback.

- [ ] **Step 1: Write failing tests** mounting the real HeadContent after SSR tags. Assert one title/description/canonical and one intended schema of each type after startup, navigation, back/forward and rapid navigation before initial data settles:

  ```javascript
  expect(document.querySelectorAll("title")).toHaveLength(1);
  expect(document.querySelectorAll('[data-seo="ssr"]')).toHaveLength(0);
  expect(document.querySelector('link[rel="canonical"]').href).toBe(expectedUrl);
  ```

  An unrelated script/style/font link and third-party meta remain untouched; running removal twice is harmless. No-JS raw HTML still has SEO tags. Use real browser navigation assertions in seo.spec.mjs rather than only jsdom.

- [ ] **Step 2: Run red:** npx vitest run --config vitest.admin.config.ts tests/admin/seo-handoff.test.tsx tests/admin/seo-head.test.tsx; expect duplicate/stale tags or missing adapter failure.
- [ ] **Step 3: Implement** handoff immediately before createRoot, not on a delayed effect; convert all public head functions to shared output and remove their obsolete duplicate JSON-LD. Keep HeadContent, all components, effects and ImageFade untouched.
- [ ] **Step 4: Run green:** Step 2, then node scripts/check.mjs e2e seo after registering the suite in scripts/check.mjs and the existing built-backend/browser fixture. Confirm browser error list empty and initial/no-JS/raw HTML assertions agree.
- [ ] **Step 5: Commit:** stage the exact files in this task (spell all modified route paths explicitly, no git add .); git commit -m "feat: hand server SEO tags off to shared client head".

### Task 5: Complete sitemap, robots and publication-safe enumeration

**Files:** Create backend/src/seo/sitemap.ts, backend/test/seo-sitemap.test.mjs. Modify backend/src/seo/routes.ts, public/robots.txt and scripts/seo-site.mjs for configured-origin robots generation; scripts/site-html.mjs emits it through the existing Vite plugin for both build paths. Extend scripts/seo-site.test.mjs.
**Interfaces:** SitemapEntry = { loc: string; lastmod?: string }; iterateSitemapEntries(pool: Pool, site: SeoSite, clock: Clock): AsyncIterable<SitemapEntry>; buildSitemapDocument(entries: SitemapEntry[]): string. /api/seo/sitemap.xml serves XML or index; /api/seo/sitemap-:part.xml serves deterministic parts. Internal routes share the same complete enumeration generation.

- [ ] **Step 1: Write failing tests** with 1,205 products and 501 posts, including inactive/type/future edge cases. Assert all published URLs appear exactly once, no private/fallback/draft URLs, real UTC lastmod or omitted, XML escaping and canonical origin. Test empty data retains static pages:

  ```javascript
  assert.equal(productLocs.length, 1205);
  assert.equal(new Set(allLocs).size, allLocs.length);
  assert.equal(robots.match(/^Sitemap:/gm).length, 1);
  ```

  Exercise 50,001 entries with a fake iterator: index+parts, max 50,000 URLs and 50 MB each, no truncation. Assert shared refresh on parallel requests, cache expires after 60 seconds, failed refresh 503/no-store and HEAD empty; invalid part 404.

- [ ] **Step 2: Run red:** npm --prefix backend run build && node --test backend/test/seo-sitemap.test.mjs scripts/seo-site.test.mjs.
- [ ] **Step 3: Implement** deterministic 500-row keyset DB batches and XML/index output, not capped public list calls. Use publication predicates from Task 2; robots is generated from SITE_DIR, no hardcoded brand URL.
- [ ] **Step 4: Run green:** Step 2; all tests pass, including count/size/cache errors and blank-site robots origin.
- [ ] **Step 5: Commit:** git add backend/src/seo/sitemap.ts backend/test/seo-sitemap.test.mjs backend/src/seo/routes.ts public/robots.txt scripts/seo-site.mjs scripts/site-html.mjs scripts/seo-site.test.mjs docs/superpowers/plans/2026-11-29-seo-performance.md && git commit -m "feat: generate complete public sitemap and robots declaration".

### Task 6: Stop sanitizer scheme requests with identical article HTML

**Files:** Modify src/features/admin/content/rich-content.ts, src/lib/content-html.ts, tests/admin/editor-content.test.ts, tests/admin/article-render.test.ts; create tests/fixtures/article-sanitizer.json; extend tests/e2e/seo.spec.mjs.
**Interfaces:** Keep readRichContent, sanitizeRichHtml, writeRichContent and renderArticle signatures unchanged. Existing RenderedArticle { html, toc } remains byte-equivalent for the same inputs.

- [ ] **Step 1: Write failing regression tests** with the live html-v1 synthetic media case, valid UUID, remote image, empty/legacy text, captions and XSS. Capture baseline renderArticle output as fixed reviewed fixtures, not runtime old/new dual implementations. Browser test records requestfailed/request events before rendering:

  ```javascript
  assert.equal(unsupportedSchemeRequests.length, 0);
  assert.equal(actual.html, expectedHtml);
  assert.deepEqual(actual.toc, expectedToc);
  ```

  Preserve editor data-media-id round trips; UUID resolves to /api/media/<uuid>, synthetic image remains absent. Assert CSP/console aren't suppressed to hide failures.

- [ ] **Step 2: Run red:** npx vitest run --config vitest.admin.config.ts tests/admin/editor-content.test.ts tests/admin/article-render.test.ts, then node scripts/check.mjs e2e seo. Browser regression must reproduce ERR_UNKNOWN_URL_SCHEME on unchanged code even if jsdom assertions already pass.
- [ ] **Step 3: Implement** inert intermediate DOM/template processing so no unsupported src is attached to a resource-loading document. Keep public resolution/removal before activation and preserve admin stored HTML rules; never restore missing images or weaken sanitizer/CSP.
- [ ] **Step 4: Run green:** repeat Step 2. All fixtures identical, zero scheme requests; later Lighthouse verifies all three BP failures gone, not just console silence.
- [ ] **Step 5: Commit:** git add src/features/admin/content/rich-content.ts src/lib/content-html.ts tests/admin/editor-content.test.ts tests/admin/article-render.test.ts tests/fixtures/article-sanitizer.json tests/e2e/seo.spec.mjs docs/superpowers/plans/2026-11-29-seo-performance.md && git commit -m "fix: keep media placeholder sanitization inert".

### Task 7: Release wiring, canonical routing and actual cPanel proof

**Files:** Modify ops/passenger/app.cjs, ops/deploy.cjs, ops/frontend.htaccess.template, public/.htaccess, scripts/build.mjs, docs/build-and-deploy.md; extend scripts/auth-passenger.test.mjs and scripts/content-release.test.mjs. Create ops/seo-routing.cjs, scripts/seo-routing.test.mjs, scripts/seo-host-proof.mjs, scripts/seo-host-proof.test.mjs, scripts/seo-bootstrap.mjs, scripts/seo-bootstrap.test.mjs.

**Execution ruling (Task 7):** local-only; no production requests, cPanel/SSH actions, deploys or workflow dispatch. Step 4 real-host proof is an owner-run gate, not implementer permission. The proof CLI accepts optional --environment-root <isolated-canary-root> (defaults to the current directory) to read/compare actual pinned filesystem bytes, refuses non-staging configs before network probes, and collects A/B/A/cleanup over four invocations. See docs/build-and-deploy.md for exact commands, pending/pass outputs and canary-CI provisioning prerequisite. Bootstrap generator reads only an explicit real source commit; post-merge checksums cannot be invented in advance.
**Interfaces:** verifySeoHostReceipt(receipt): void exported from seo-host-proof.mjs rejects incomplete proof. CLI: node scripts/seo-host-proof.mjs --base-url <approved-canary-url> --output <persistent-json-path>; no SSH mutations. Receipt v1 fields: measuredAt, sourceSha, releaseId, dispatchReached, redirectMatrix, headEmpty, apiJsonPreserved, exclusionsPreserved, shellConfigMatched, pointerCycle, oldAssetMatched, rollbackMatched, cleanupVerified; all booleans true, pointerCycle exactly ["A","B","A"], redirects status 301 and expected configured Locations. Build also writes frontend/seo-capabilities.json = { version: 1, releaseId, sourceSha, renderer: "/api/seo/render" }; deploy/Passenger validate it against the release manifest plus compiled renderer and site-snapshot presence. Absence means legacy SPA; malformed/mismatched capabilities abort activation. No manifest schema bump or database migration.

- [ ] **Step 1: Write failing tests** of rewrite ordering and receipt validation. Assert http/www public requests preserve escaped path/query to fixed HTTPS origin, canonical request has no loop, API POST stays JSON, ACME/admin/api-test/node-test/assets/_bibi boundaries survive. Reject omitted/false receipt fields and mismatched source/shell/config on A→B→A.
- [ ] **Step 2: Run red:** node --test scripts/seo-routing.test.mjs scripts/seo-host-proof.test.mjs scripts/auth-passenger.test.mjs scripts/content-release.test.mjs. Expect missing routing/receipt contract.
- [ ] **Step 3: Implement** release-pinned shell+seo-site.json loading and internal rewrites into Task 3/5. Update activation/rollback compatibility: enabling tools on a pre-SEO release must retain old fallback, not route to a nonexistent handler. Document no broad SSH/production edits. Require capability proof before enabling rewrite; do not trust an unversioned marker.
- [ ] **Step 4: Run green locally and obtain separate host proof:** Step 2 plus an Apache/container rewrite test is necessary, not sufficient. With Minh's authorized cPanel canary, route a public HTML canary behind actual LiteSpeed to Passenger; measure cold/warm GET/HEAD, redirects/exclusions, new release and rollback/old asset. Validate the saved receipt. If rewrite dispatch fails, STOP and ask to approve the spec's PHP fragment gateway alternative; do not silently implement it.
- [ ] **Step 5: Commit** explicit files from this task with message "feat: wire SEO routing with release-safe Passenger dispatch". In docs require post-merge bootstrap pinned to exact merge SHA and SHA256SUMS for every changed tool/template. Minh runs/verifies it in cPanel before production Approve; application upload never updates /home/vhplasti/bibi-deploy/tools. No invented future checksum or production-live claim.

### Task 8: PR 1 main-versus-candidate screenshot and animation parity

**Files:** Create scripts/seo-evidence.mjs, scripts/seo-evidence.test.mjs, tests/e2e/seo-parity.spec.mjs, docs/seo-parity-evidence.md and its evidence index. Modify scripts/check.mjs/scripts/check-stages.test.mjs/package.json/package-lock.json only for explicit manual-suite registration and exact pngjs@7.0.0 dev dependency.
**Interfaces:** compareFrames(beforePng: Buffer, afterPng: Buffer): { differingPixels: number; maxChannelDelta: number }; CLI node scripts/seo-evidence.mjs --baseline-url <url> --candidate-url <url> --output <persistent-dir> --resource-manifest <local-manifest>. It writes manifest.json containing source/asset hashes, DB fixture ID, browser/viewport/motion/network settings, screenshot paths, video paths and differences.

- [ ] **Step 1: Write failing tests** with identical PNGs and a one-channel/one-pixel change (must fail parity). Browser fixture compares all ten route types at mobile 390×844 and desktop 1440×1000, normal motion, same installed fonts, frozen content time and seeded DB; don't mask regions or disable animations. Capture initial font/image states, reveal on scroll, 5500 ms hero cycle and 1800 ms crossfade, Parallax/ScrollExpand/SplitWords/Tilt/FilmStrip/Magnifier hover/scroll, focus and SPA/back navigation. Assert:

  ```javascript
  assert.equal(compareFrames(a, a).differingPixels, 0);
  assert.equal(compareFrames(a, onePixelChanged).differingPixels, 1);
  ```

  Controller's deterministic-capture direction supersedes the original live-network matrix: install the same Playwright clock, runFor fixed steps, pause/seek CSS/Web Animations with CDP, and use identical absolute scripted scroll positions plus settling. Disable cache and forbid live network. Main-to-main control must be zero before branch comparison. Mandatory matrix is populated/cold, all ten page types × both devices; empty/warm only if cheap. Subsequent controller ruling authorizes excluding only pixels inside cross-origin Google Maps iframes with identical src, position and size asserted on every pair; raw counts remain retained, every other pixel stays zero tolerance. Main-only article bibi-media: unknown-scheme errors are allowed. The branch and main comparison roles may allow only the three exact home transition messages with per-message counts identical to both main control roles; all other branch errors fail. Gate source pins and full branch coverage explicitly. Serve candidate images from its own build and assert media-byte equality. Other nondeterministic effects require video review, never a tolerance. Snapshot errors are baseline only when main-to-main reproduces them. No production effects are edited. Review-deferred coverage: exhaustive early-loading/FOUC frames, sub-step animation timing and complete long-page sampling; do not claim these are certified.

- [ ] **Step 2: Run red:** node --test scripts/seo-evidence.test.mjs; comparator is absent. First PR 1 browser evidence run is an acceptance experiment, not expected to fail if parity holds.
- [ ] **Step 3: Implement** exact RGBA comparison and reproducible browser capture using existing Playwright. Per the Task 8 controller instruction, pin fetched current main's exact SHA and build its source locally with the identical DB; record its merge-base separately, and never substitute a downloaded production build. Keep raw recordings outside git; commit manifests/report links/checksums.
- [ ] **Step 4: Run green:** Step 2 and node scripts/check.mjs e2e seo-parity. Require zero unapproved differences AND video/interaction review. Capture errors/inability to synchronize as blockers, not a parity pass.
- [ ] **Step 5: Commit:** git add scripts/seo-evidence.mjs scripts/seo-evidence.test.mjs tests/e2e/seo-parity.spec.mjs scripts/check.mjs package.json package-lock.json && git commit -m "test: gate SEO changes on loading and motion parity".

### Task 9: Lighthouse remeasurement loop and verified-only safe candidates

**Files:** Create scripts/seo-lighthouse.mjs, scripts/seo-lighthouse.test.mjs; modify package.json/package-lock.json for exact lighthouse@13.6.0. Optional candidate changes ONLY in vite.cpanel.config.ts, scripts/site-html.mjs, scripts/seo-site.mjs, src/router.tsx or src/lib/seo.ts; do not modify animations/analytics semantics. Record results in docs/superpowers/reports/2026-11-29-seo-pr1.md.
**Interfaces:** summarizeLighthouse(reports): { cells: { path: string; device: "mobile" | "desktop"; categories: Record<string, number>; metrics: Record<string, number> }[]; failed: string[] }; CLI node scripts/seo-lighthouse.mjs --baseline-url <url> --candidate-url <url> --output <dir> --runs 3 [--require-target]. Fixed ten routes are those in perf-research.md. CLI waits ten seconds between production runs, bounded one retry for transport failure, saves all attempts.

- [ ] **Step 1: Write failing tests** with category 0.95 (fail), 0.96 (pass), missing/null category (fail), absent route/device (fail) and a run with agentic-browsing 0.67 (fail). No core-category allowlist:

  ```javascript
  assert.equal(summarizeLighthouse(allCategories96).failed.length, 0);
  assert.ok(summarizeLighthouse(oneCategory95).failed.length > 0);
  assert.ok(summarizeLighthouse(agentic67).failed.length > 0);
  ```

  Assert reports retain FCP/LCP/TBT/CLS/SI/LCP element, category keys, run versions, network headers, request chain, CPU/unused JS and every attempt. Default mode records unmet target without claiming success; --require-target exits nonzero on any failed/missing run.

- [ ] **Step 2: Run red:** node --test scripts/seo-lighthouse.test.mjs.
- [ ] **Step 3: Implement** matrix collection using the built cPanel artifact with backend/MariaDB and pinned browser, then production only when authorized. Run three interleaved baseline/candidate cold audits for each affected device/route for each isolated hypothesis: (a) preload only known critical public data+matching modules, (b) prune genuinely dead eager dependencies, (c) exact full CSS inline preserving cascade. Check API cache/CORS reuse; never image/font preload in PR 1. Each is optional: retain only if positive median savings exceed baseline range, no category/metric regression and Task 8 parity passes. Otherwise remove candidate, keep measurement evidence. No Brotli/HTTP2 “optimization” since already active; no unapproved CDN deployment.
- [ ] **Step 4: Run green:** Step 2; repeat matrix after EACH retained candidate, then full ten-by-two baseline/candidate set. Report all categories including agentic-browsing; classify failures without inventing remedies outside this scope. Zero candidates is acceptable if none has verified gains.
- [ ] **Step 5: Commit** harness/report and only independently verified candidate files, explicitly staged, with "perf: measure and retain only parity-safe delivery gains".

### Task 10: PR 1 integration, bootstrap gate and release report

**Files:** Update docs/superpowers/reports/2026-11-29-seo-pr1.md and docs/build-and-deploy.md; no new implementation surface.
**Interfaces:** Consumes Task 7 host receipt, Task 8 parity manifest and Task 9 matrix; report identifies exact main/candidate/browser/data SHAs, commands, failures, exclusions and status of the final target.

- [ ] **Step 1: Write a failing report checklist**: every Task 1–9 proof/link present, no fake live-host claim, all expected release tools listed for hash-pinned post-merge bootstrap; metadata/404/outage/sitemap/BP gates must not be omitted.
- [ ] **Step 2: Run red:** manually check the unfilled report; missing evidence blocks acceptance. This is a release-evidence gate, not a fabricated automated test.
- [ ] **Step 3: Fill the report** after real checks; run npm run check and npm run build, resolve change-caused failures, include full summaries. Have independent reviewer inspect exact diff and head/route/schema/security/parity evidence. PR 1 can document unmet final performance goals pending PR 2; never mark >95 achieved prematurely.
- [ ] **Step 4: Verify green:** full check/build exit 0; raw requests/head navigation/BP pass, host receipt verified and parity reviewed. Obtain production approval only after post-merge hash-pinned bootstrap verification; after deploy run bounded raw probes, old-client checks and production Lighthouse again. If no host permission, leave host/deployment gate OPEN and stop delivery, not documentation.
- [ ] **Step 5: Commit:** git add docs/superpowers/reports/2026-11-29-seo-pr1.md docs/build-and-deploy.md && git commit -m "docs: record SEO release evidence and remaining score gaps".

## PR 2 — four separately approved candidates

Preparation begins from accepted PR 1 on disposable item branches; no unapproved item in PR 2 delivery. At each item's Step 3, commit the preparation candidate on its item branch to obtain an immutable candidate SHA, then capture evidence. At Step 5 transfer only the approved commit to delivery; record both source and delivery SHAs and verify the reviewed patch/asset hashes are unchanged. Content changes after approval invalidate it and require fresh evidence. Do Tasks 11–14 independently, then integrate Task 15.

### Task 11: First-viewport image preload candidate

**Files:** Create site/performance.config.ts and site/tests/performance.test.tsx; modify backend/src/seo/model.ts, backend/src/seo/render.ts and scripts/seo-site.mjs; extend backend/test/seo-http.test.mjs. Add optional performance export through src/platform/site.ts and src/platform/site-contract.ts; keep absent config valid for blank/new sites.
**Interfaces:** New optional HeadModel.imageHints: Record<string, { href: string; media?: string; type?: string; imagesrcset?: string; imagesizes?: string }[]>; buildSeoHead copies only matching route hints from new optional SeoSite.imageHints (same value type) and renderer emits corresponding preload links. This preserves Task 3 renderSeoShell(shell, head), which does not accept a site argument. Initial candidate uses exact existing image files, no quality/size change; Task 13 may later update hints to approved variants.

- [ ] **Step 1: Write failing tests** asserting one home hero hint, matching collection/about hints, device-specific blog cover hints and no below-fold/unrelated/admin preload. Page head integration asserts href and actual selected image request match and only one network download occurs.
- [ ] **Step 2: Run red:** npm --prefix backend run build && node --test backend/test/seo-http.test.mjs; new hint assertions fail.
- [ ] **Step 3: Implement** optional site-owned hints; do not alter 5500/1800 ms hero timings or later-slide loading. Explicitly document accepted candidate difference: first-load ImageFade may be skipped; do not remove the global effect.
- [ ] **Step 4: Run green/evidence gate:** Task 8 captures before/after cold/warm and slow-network video/screenshots for both devices; Task 9 measures LCP/SI and no double fetch. Put evidence in PR 2 report and wait for Minh's item-1 approval BEFORE inclusion.
- [ ] **Step 5: Commit** only after approval to delivery branch: explicit files above, message "perf: preload approved first-viewport imagery"; include approval/evidence SHA in report.

### Task 12: Font loading candidate

**Files:** Modify site/site.config.ts, site/performance.config.ts, scripts/site-html.mjs, scripts/seo-site.test.mjs and site/tests/performance.test.tsx; no font family/weight/layout change.
**Interfaces:** site performance fontPreloads?: { href: string; type: "font/woff2"; crossOrigin: "anonymous" }[], consumed by shell generation. Initial candidate keeps Google Fonts display=swap and preloads only exact currently used WOFF2 subsets. If explicit display policy needs change, present a separate swap/block/fallback candidate; don't switch silently.

- [ ] **Step 1: Write failing tests** for exact font href/CORS, no duplicate downloads, current family/weights and blank-site optional behavior. Test blocked/slow font responses preserve readable content and report every changed fallback frame.
- [ ] **Step 2: Run red:** node --test scripts/seo-site.test.mjs && npx vitest run --config vitest.admin.config.ts site/tests/performance.test.tsx; new preload assertions fail.
- [ ] **Step 3: Implement** only the candidate policy in site configuration and generic generator; exact binary hashes retained. Do not self-host/subset/change font metrics without showing that as a new candidate difference.
- [ ] **Step 4: Run green/evidence gate:** same commands, Task 8 videos at cold/slow/blocked-font states, Task 9 FCP/LCP/CLS results. Minh approves item 2 with the exact final display policy and hashes; absent approval retain PR 1 fonts unchanged.
- [ ] **Step 5: Commit** explicit approved files with "perf: apply reviewed font loading policy" and approval receipt.

### Task 13: Near-identical responsive image pipeline candidate

**Files:** Create scripts/responsive-images.mjs, scripts/responsive-images.test.mjs. Modify package.json/package-lock.json (build-only sharp@0.34.5), scripts/build.mjs, site/performance.config.ts, image components/routes listed in the map and site/tests/performance.test.tsx.
**Interfaces:** buildImageVariants({ inputs, outputDir, widths, quality }): Promise<{ source: string; width: number; height: number; variants: { format: "avif" | "webp"; width: number; url: string; sha256: string }[] }[]>; generated manifest in frontend assets with content-hashed variant filenames. Inputs are explicit site-owned public image allowlist; originals retained for gallery zoom/Magnifier and rollback. Proposed preparation settings: widths [480,768,1280,1920], never upscale, WebP quality 82 and AVIF quality 60, orientation/color profiles preserved.

- [ ] **Step 1: Write failing tests** for no upscaling/duplicate widths, aspect ratio/color/alpha, repeatable hash manifest, unsupported input failure and no overwrite of originals. DOM tests assert existing img classes/alt/loading/dimensions preserved, correct sizes matches actual CSS layout at both viewports, AVIF/WebP picture fallback and one selected request. New wrappers must not introduce layout boxes or alter effect targets.
- [ ] **Step 2: Run red:** node --test scripts/responsive-images.test.mjs && npx vitest run --config vitest.admin.config.ts site/tests/performance.test.tsx; expect missing generator/attributes. Include gallery/LazyImage behavior assertions in this site test file, rather than an unnamed future test suite.
- [ ] **Step 3: Implement** build-time variants and explicit responsive picture/srcset integration; no URL guessing or runtime recompression. Generate hints from the same selected-source manifest to prevent preload double fetch. Keep full-resolution original zoom semantics and all effect classes/timers; no crop/layout changes. Update build validation for hashed immutable assets/old clients.
- [ ] **Step 4: Run green/evidence gate:** tests, build twice for deterministic hashes, Task 8 both-device before/after closeups and loading/slide/zoom video; quantify decode differences and bytes. Task 9 checks score/CLS and actual transfer. Proposed widths/quality are candidates only: Minh approves item 3 exact artifacts or request different settings and repeat.
- [ ] **Step 5: Commit** only approved variants/settings/component changes, explicitly staged (generated artifacts only if current build convention versions them), with "perf: deliver reviewed responsive image variants".

### Task 14: Accessible click-to-load Maps facade candidate

**Files:** Create src/components/click-to-load-map.tsx and tests/admin/click-to-load-map.test.tsx; add licensed site/assets/maps/studio-map.webp. Modify site/pages/contact.tsx, src/components/site-footer.tsx, site/site.config.ts, src/platform/site-contract.ts and blank-site/message scaffolding for optional facade config/copy.
**Interfaces:** ClickToLoadMap({ src, title, facade, className, loadLabel }: { src: string; title: string; facade: string; className?: string; loadLabel: string }): JSX.Element. Preserve each existing iframe's dimensions/title/src/accessibility and exact containing layout; iframe mounts only after native button click/Enter/Space.

- [ ] **Step 1: Write failing tests**:

  ```javascript
  expect(screen.queryByTitle(existingIframeTitle)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: loadLabel }));
  expect(screen.getByTitle(existingIframeTitle)).toHaveAttribute("src", existingSrc);
  ```

  Test keyboard activation, missing/failed facade image still has accessible button with fixed footprint, CSP/error path and no third-party map requests before activation. Once mounted, preserve Maps interaction and do not reload on incidental parent render. Test both footer and contact instances.

- [ ] **Step 2: Run red:** npx vitest run --config vitest.admin.config.ts tests/admin/click-to-load-map.test.tsx; verify pre-click browser request assertion fails on current iframe integration.
- [ ] **Step 3: Implement** optional site-owned facade; obtain a licensed owner-approved look-alike asset before shipping (do not scrape Google tiles or request a new secret). Core has no hardcoded address/map image/copy. Keep other footer/contact effects unchanged; do not move click deferral to other widgets.
- [ ] **Step 4: Run green/evidence gate:** tests and real browser network observation, plus before/after screenshots and video showing pre-click appearance, scroll, keyboard, activation and loaded map. Task 9 measures removal of Maps startup work. Minh approves item 4 exact facade/interaction before inclusion; missing asset/rights is a blocker.
- [ ] **Step 5: Commit** explicit approved component/site/blank-site/test files with "perf: load maps through reviewed click facade"; record approval.

### Task 15: PR 2 combined approval ledger and final all-category loop

**Files:** Update docs/superpowers/reports/2026-11-29-seo-pr2.md, docs/build-and-deploy.md; modify scripts/seo-evidence.mjs and scripts/seo-evidence.test.mjs to validate evidence receipts.
**Interfaces:** Approval ledger per item { item: 1|2|3|4; candidateSha: string; assetHashes: string[]; evidenceManifestSha256: string; approvedBy: "Minh"; approvedAt: string; decision: "approved" }; no default approvals. Export verifyApprovalLedger(ledger, evidenceManifest): void from scripts/seo-evidence.mjs; reject missing/mismatched receipts. Same Task 9 --require-target CLI is the final gate.

- [ ] **Step 1: Write failing tests** rejecting absent/pending approvals, changed hashes, missing mobile/desktop videos, unapproved effect differences and incomplete run matrices. A previous approval of a different SHA must fail.
- [ ] **Step 2: Run red:** node --test scripts/seo-evidence.test.mjs with pending/changed candidate fixtures.
- [ ] **Step 3: Implement** receipt validation and report ledger; integrate approved items one at a time, repeat Task 8 constrained to approved exceptions and Task 9 after each. Run npm run check and npm run build after the final integration. Every non-exempt pixel/effect difference blocks delivery.
- [ ] **Step 4: Run green/final target:** tests plus Task 9 --runs 3 --require-target across all ten page types, both devices, EVERY emitted category including agentic-browsing; all must be >0.95 in each cold run. If not reached, identify exact failed audits and measured causes, propose next permitted fix or request new approval; do not drop categories, change budgets, disable effects or claim target reached. Obtain normal deployment approval, then repeat production probes/audits and retain rollback evidence.
- [ ] **Step 5: Commit:** git add docs/superpowers/reports/2026-11-29-seo-pr2.md docs/build-and-deploy.md scripts/seo-evidence.mjs scripts/seo-evidence.test.mjs && git commit -m "docs: record approved media changes and final audit evidence".

## Self-review performed before handoff

1. **Spec coverage:** Tasks 1–5 cover metadata/DB/head handoff/sitemap/robots/statuses; Task 6 covers BP without changing HTML; Task 7 covers redirects, host security, release and bootstrap; Tasks 8–10 cover PR 1 parity/verified gains/check/build; Tasks 11–15 cover the four individually reviewed exceptions and final target. Body summary deliberately removed. No implementation gap is disguised as permission.
2. **Step scan:** Every implementation task names its interface, files, test assertions, red/green commands and commit. Task 10 explicitly labels its manual release-evidence checklist instead of pretending a deployment approval is an automated unit test. Candidate values in Tasks 11–14 are preparation defaults, not final approvals.
3. **Type consistency:** buildSeoHead uses SeoSite/SeoPage everywhere; renderSeoShell consumes HeadModel; client adapter consumes the same model; resolveSeoPage null/throw semantics match HTTP 404/200 outage; sitemap has its own 503 contract; Task 11 is an explicit optional type extension.
4. **Review Focus coverage:** malicious path/Host (2/3/7), outage/publication (2/3/5), old worker/bootstrap/rollback (7), startup navigation/loading/motion (4/8/11–15), rich HTML/maps/blocked assets (6/14) each have concrete failing assertions or capture gates.
5. **Proportion:** Interfaces/constraints appear once; task bodies specify boundaries and assertions, not full application implementations. One requested plan retains independently reviewable SEO, BP, harness and four media work units.
6. **Unsettled gates, not silent assumptions:** actual LiteSpeed dispatch is unproven; PHP alternative requires a new decision if it fails. No safe optimization yet has measured before/after gains. Exact font policy/media quality/facade rights need preview approval. Lighthouse's extra agentic category is included, but remediation outside the allowed scope requires Minh's decision. There is no guarantee the four exceptions alone reach 96 everywhere.

## Execution handoff

Plan complete; no implementation authorized by this document commit. Please review this plan and confirm it captures the intended scope. Choose Subagent-driven (fresh implementer/reviewer per task) or Native (one implementation session plus final independent review). Recommend Subagent-driven because hosting, shared head contracts and separately approved media candidates need independent gates.
