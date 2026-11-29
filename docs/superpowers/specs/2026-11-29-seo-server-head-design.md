# SEO and performance delivery design

Status: scope updated from Minh's decisions; implementation awaits plan review (2026-11-29).
Plan: docs/superpowers/plans/2026-11-29-seo-performance.md.

## Intent and evidence

Customers discover BiBi through its notebooks and search engines, then contact the studio for wholesale purchases. Improve discoverability, previews and delivery without redesigning the catalogue.
The research snapshot is main e1cdfbf; production /version.json reported a6df248. Twenty production Lighthouse 13.6.0 runs measured mobile Performance 62–92, desktop 70–94. See /home/ubuntu/repos/seo-audit-artifacts/perf-research.md and raw reports. These are single-run baselines, not proof that any optimization has verified gains.
The site is CSR (createRoot): public URLs return the same empty-root shell. LiteSpeed rewrites to _bibi/index.html; /api is Node24 Passenger. Sitemap is currently HTML, unknown paths return 200, canonical host/scheme redirects are absent.

## Global constraints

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

Literal wall-clock frame equality and earlier paint are incompatible. PR 1 must preserve the loading/effect sequence and timings relative to existing triggers, not introduce skipped fades or font swaps. Any ambiguous difference blocks inclusion, rather than being silently accepted.

## Delivery split

### PR 1 — no visible change

1. Server title, description, canonical, OG/Twitter and JSON-LD; DB-generated sitemap; robots Sitemap declaration; real missing-route/content HTTP 404; HTTP/www to HTTPS canonical-host 301.
2. Shared head builders and explicit removal of marked server tags before the first client head mount; no duplicate/stale tags on SPA navigation.
3. Post Best Practices correction: prevent transient bibi-media: resource requests from sanitization while preserving identical final article HTML and existing valid-media/admin behavior.
4. Only safe delivery/JS changes with measured repeatable gains AND loading/animation parity. Research produced hypotheses, not verified optimization gains: this scope may legitimately contain zero performance optimizations.
5. Hosting dispatch proof, release/rollback tests, screenshot/video parity against main and Lighthouse remeasurement. PR 1 is an incremental release, not a claim that the final >95 target has already been reached.

Hero/image preload is explicitly NOT in this safe scope. Brotli, gzip, HTTP/2/3, immutable hashed assets and font preconnect already work; do not claim them as new gains.

### PR 2 — prepare four separately approved exceptions

1. Preload hero/first above-the-fold images; Minh accepts first-load ImageFade skipping only after reviewing the evidence.
2. Font preload and font-display adjustment; fallback text may briefly appear, subject to reviewed exact policy.
3. Image recompression plus mobile variants, srcset/sizes and AVIF/WebP; near-identical, not necessarily pixel-identical.
4. Google Maps behind a static look-alike, click-to-load facade.

Every exception has its own before/after mobile/desktop screenshots and loading/interaction video, measured results, affected files, residual differences and written Minh approval tied to the candidate SHA/asset hashes. Preparation branches/patches may demonstrate candidates; unapproved candidates do not enter the PR 2 delivery branch or deploy. These permissions do not authorize changing any other effect, layout, text, color or font family/weight/metrics.

## PR 1 architecture

### Routing and shell

Keep existing assets/files, /api, /node-test, /.well-known, /_bibi, /admin and /api-test boundaries. Unknown frontend paths must also reach the renderer, not static 200 fallback.
First prove an internal rewrite into a renderer under the existing /api Passenger mount on actual LiteSpeed. Preserve the original encoded path/query once, reject malformed/ambiguous traversal, and never derive canonical origin from an untrusted Host/forwarded header.
If Passenger dispatch fails, stop for an architecture decision; the fallback proposal is a minimal PHP front controller fetching only a Node head/status fragment, not a second PHP DB/SEO implementation.
Canonical redirects use the configured fixed HTTPS origin and preserve path/query without redirect loops. Certificate challenges retain their hosting exception. API JSON statuses, POST handling and private routes must not accidentally become HTML.

ops/passenger/app.cjs resolves current's real path and supplies frontend/index.html and a generated site SEO snapshot to createApp. Cache shell/config by pinned worker release; restart picks up the next release. Retained hashed assets support old clients and rollback.
Render before API Helmet CSP or isolate HTML-specific headers: match existing no-store and page-compatible Report-Only CSP/HSTS/nosniff/referrer policy. Do not enforce API CSP on fonts, maps or images. Preserve the built body/root/module scripts/CSS/fonts/preloads byte-for-byte.
Escape HTML attributes/text; JSON-LD escapes less-than/closing-script sequences. Replace base title/description, not append duplicates. GET/HEAD status/headers agree and HEAD has no body. Do not leak DB errors or private paths.

### Data and metadata

Public paths: /, /products, /products/:slug, /collections, /collections/:slug, /blog, /blog/:slug, /about, /contact. Product-type slug wins over product slug; products store type code and collection slug.
Use existing public-service reads and publication/active filters. Public lists cap at 500: sitemap needs separate deterministic batched enumeration, not those capped endpoints. Static page metadata comes from generated site/messages configuration; no DB pages table is invented.
Mirror the actual routes: ignore page on products, types and collections. The products index describes the first 12 newest products; type and collection pages describe all matches. Only blog paginates, at 9 posts per page with normalized/clamped page values. Canonical preserves page only on blog (omitting page=1); remove irrelevant search parameters without changing the visible listing. Do not index admin/API utilities or invent hreflang URLs.
Generate a build-time mapping for existing bundled image/cover overrides so server OG/schema agree with current client imagery; namespace product/article/collection keys to prevent cross-kind slug collisions.

Use one dependency-free head model/builder in backend/src/seo, imported by the frontend adapter without Node, React, browser or site-alias dependencies. Supply normalized site/route data at the boundary; do not import TSX route modules into Node.
Organization on all public routes (retain configured logo/contactPoint/sameAs); WebSite on home; Product on product details with truthful category and without invented price/Offer/availability; BreadcrumbList on product/collection/article; Article on posts; CollectionPage/ItemList on collection and type listings and on the products, collections and blog index pages. Add existing client canonical/OG-image gaps through shared builders. Preserve optional Search Console verification through site.seo.googleSiteVerification; Minh supplies the value and verifies/submits the sitemap, never the implementation agent inventing one.
Tags carry data-seo="ssr"; client removes only those tags before mounting TanStack HeadContent. Share builders and update tags on navigation/back/forward. Do not disable HeadContent or remove styles/fonts; existing route JSON-LD must not duplicate the new route output.

### Sitemap and failures

Generate absolute canonical URLs and truthful updated_at lastmod for all published products, due posts, active types/collections and static pages. XML-escape values, dedupe, and omit unknown lastmod rather than using request time.
Use 500-row keyset batches, bounded 60-second public sitemap cache with single-flight refresh, and no-store errors; DB failure returns sitemap 503, never a cached-looking empty 200. Split above 50,000 URLs or 50 MB into sitemap index/parts, or block release if that implementation is not supplied; never truncate.
robots retains existing Allow policy and adds exactly one Sitemap entry. Missing public routes/content render the same client 404 UI inside a 404 shell; DB exceptions return the plain 200 shell.

### Post Best Practices

The live post contains synthetic durable media IDs. sanitizeRichHtml sets bibi-media: src in an active-document detached div; renderArticle removes invalid images only afterwards. Chrome still requests the unsupported schemes and BP scores 73.
Keep intermediate parsing inert until public URLs are resolved or invalid images removed. Preserve the final sanitized HTML byte-for-byte, captions, formatting, valid UUID media URLs and admin storage/editor semantics. Do not restore absent legacy images, suppress console errors or weaken CSP.

## Evidence and acceptance

- All ten page types × mobile/desktop: raw HTML, statuses/redirects, canonical/tag counts, structured data, escaping, no unsupported resource requests, sitemap completeness beyond 500, outage behavior and security headers.
- PR 1 compares main and candidate with the same DB, fonts, browser, viewport, clock and motion preference. Zero unapproved pixel differences; test initial loading, timed frames, scrolling, hover/magnifier, slide changes and client/back navigation. Do not force reduced motion, disable transitions or mask changed content.
- Safe optimization acceptance: isolated candidate vs same-main baseline, at least three interleaved cold runs per device/route affected; positive median gain exceeding baseline spread, no regression elsewhere, and parity. Revert/exclude failed candidates.
- Final target: every emitted numeric Lighthouse category >0.95 in three cold runs on both devices for each of the ten representative page types. Pin 13.6.0 and Chromium. It also emits agentic-browsing (baseline 67); do not silently discard that category. New scope needed to fix a failing audit must return to Minh, not weaken the gate.
- Remeasure after each approved PR 2 item and after deploy; archive reports, filmstrips, network/CPU diagnostics and approval receipts. Do not cherry-pick successful runs or promise that the four items guarantee the target.

## Deployment and outstanding gates

Read docs/build-and-deploy.md. Routing/Passenger changes affect tools outside the app archive. After merge, produce a bootstrap pinned to the exact merged commit and SHA256SUMS, have Minh run/verify it in cPanel, then obtain production approval; an app upload does not update tools. No placeholder hashes or broad SSH access.
Verify actual LiteSpeed rewrite→Passenger dispatch, redirects/no loops, GET/HEAD, private/API/static exclusions, cold start, A→B→A release switches, old-tab asset loading and rollback. Do not accept Apache/Vite/unit results as hosting proof.
Open gates: Passenger dispatch versus the PHP fallback, exact font-display policy and approved image quality/widths/facade asset, evidence of any safe PR 1 optimization gain, and any additional work required by agentic-browsing. None authorizes implementation/deploy without the stated reviews.
