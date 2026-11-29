# SEO: server-rendered head, sitemap, 404s and redirects — design

Status: draft for Minh's approval (2026-11-29)

## Intent
People who buy a BiBi notebook see `bibistudio.vn` on the back cover. Some are potential wholesale buyers. They search Google for "bibistudio" or for BiBi's notebook lines, browse the collections and the products they like, then contact BiBi using the details on the site to negotiate. Minh wants those searches to put bibistudio.vn first, with good SEO scores.

## Current state (measured 2026-11-27 on `e1cdfbf`)
- The public site is a client-rendered SPA (`src/main.tsx` `createRoot`). Every URL returns the same 3,170-byte shell: title "BiBi Studio", one generic description, `<div id="root"></div>`. There is no canonical, no `og:*` and no JSON-LD until JavaScript runs. Zalo and Facebook previews never get per-page data.
- `/sitemap.xml` returns the SPA shell as `text/html`. `robots.txt` has no `Sitemap:` line.
- Unknown URLs return 200. `http://`, `www.` and `http://www.` return 200 and do not redirect.
- Lighthouse mobile: home Performance 57, LCP 8.5 s; product page 93. SEO score is 100, which hides all of the above.
- Requests reach LiteSpeed. `ops/frontend.htaccess.template` rewrites unmatched paths to `_bibi/index.html`. `/api` is the Node Passenger mount (`ops/passenger/app.cjs`).

## Goals
1. Every public URL returns HTML whose `<head>` already carries that page's title, description, canonical, Open Graph/Twitter tags and JSON-LD, built from the database.
2. A complete `/sitemap.xml` built from the database (all published products, product types, collections, posts, plus static pages). `robots.txt` names it.
3. Unknown product, type, collection or post slugs and unknown paths return HTTP 404. The page still shows the existing client 404 UI.
4. `http://`, `www.` and `http://www.` 301 to `https://bibistudio.vn` with the same path.
5. Home LCP improves without any visual change (hint the hero image so it loads earlier).
6. Measured after each deploy (Lighthouse mobile, raw-HTML checks, Rich Results/Schema validation); iterate until scores are good.

## Anti-goals / hard constraint
- **No visible UI change, however small** (Minh, 2026-11-29). Anything injected goes only into `<head>`. Body, root, scripts, styles and fonts stay byte-identical to the built shell. Any change that could alter pixels (image recompression or resizing, srcset, layout, text, contrast fixes flagged by Lighthouse) is out of scope. Such a change is proposed separately with before/after screenshots and waits for Minh.
- No hidden or `noscript` body text for crawlers.
- Do not resurrect unpublished or removed content from the bundled catalogue fallback.
- A database outage must never turn pages into 404 or noindex.

## Approaches (Minh picked A on 2026-11-27)
- **A. Server injects per-route head into the shell (picked).** A product added in the admin has full SEO immediately. The UI stays untouched and the risk on cPanel is low. The body is still drawn by JS, which Google handles.
- B. Prerender HTML at build time. Fastest, but products added in the admin wait for the next deploy.
- C. Full SSR on Node. Best SEO, but heaviest and riskiest on cPanel shared hosting, and it changes the deploy tools.

## Design
**Request path.** `.htaccess` keeps serving existing files and `_bibi` assets directly. It 301s non-canonical hosts and schemes first. Public HTML routes (`/`, `/products[/:slug]`, `/collections[/:slug]`, `/blog[/:slug]`, `/about`, `/contact`) and `/sitemap.xml` are internally rewritten to a renderer endpoint on the existing Passenger `/api` mount. `/admin/*`, `/api-test` and the PHP relay keep today's behavior. If rewriting into Passenger cannot work on this host, the fallback is a small PHP front controller that fetches the head fragment from Node. The first hosting acceptance test decides which.

**Renderer (backend).**
- Reads the current release's `frontend/index.html` once per worker and release, resolving hashed asset names from the file itself.
- Resolves the route with the same precedence as the client: on `/products/:slug` a product-type slug wins over a product. Data comes from the existing `public-service` functions.
- Builds the head tags with pure, dependency-free builders. These are shared with the client route `head()` functions so the server and the client emit the same values.
- Inserts the tags into `<head>`, each marked `data-seo="ssr"`. All DB text is HTML-escaped, and JSON-LD is protected against `</script>`.
- Status: 200 when found; 404 when the DB says the slug or path does not exist. On a DB error or timeout it returns the plain shell with 200, today's behavior.
- Headers: same no-store and page security headers as the current HTML. The API Helmet CSP must not be applied to pages.

**Client handoff.** CSR uses `createRoot`, and TanStack `HeadContent` does not dedupe foreign tags; a probe showed duplicated titles and stale tags after navigation. On startup, before the first route head mounts, the client removes every `[data-seo="ssr"]` element. From then on TanStack owns the head exactly as today. Once JS has run, the final DOM is the same as today's.

**Structured data.**
- Organization (name, logo, url, contactPoint/sameAs from `site/`) on every page.
- Product on product pages: name, image, description, brand, category. No price or offer is invented, because the site has no prices.
- BreadcrumbList on product, collection and post pages.
- CollectionPage/ItemList on collection and product-type pages.
- Article on blog posts.
- WebSite on home.

**Client head gaps (head-only).** Add the missing canonical on home and product pages, and an OG image on blog posts, so client and server agree.

**Sitemap.** XML generated from the DB with batched, uncapped enumeration and `lastmod` from `updated_at`, cached for a short time. Add a `Sitemap:` line to `robots.txt`. Admin and utility routes are excluded.

**Performance without visual change.**
- `fetchpriority="high"` on the first hero image.
- A `<link rel="preload">` for it in the injected head on `/`.
- Font `preconnect` is already present.

**Search Console.** Optional `google-site-verification` meta read from `site/` config. Minh verifies the site and submits the sitemap; Devin provides the steps.

## Verification
- Backend `node:test`: one HTML case per route type, escaping, a 404 for each unknown kind, 200 plain shell on DB outage, sitemap completeness beyond 500 rows, headers.
- E2E (Playwright, CI): exactly one title, description and canonical after load and after SPA navigation, with no `[data-seo]` left behind. **Pixel screenshot parity** of home, product, collection, blog post, contact and 404 against `main` at desktop and mobile widths. Any difference fails.
- After deploy: curl raw HTML and the redirects, Lighthouse mobile on the home, product, collection and post pages, validate JSON-LD (Schema.org validator / Rich Results test), then fix and repeat.

## Deploy notes
`.htaccess` and Passenger routing are deploy tools on the host. The change ships with a hash-pinned bootstrap script that Minh runs on cPanel before he approves the deploy, as in batch 2. No DB migration.

## Left to the builder
Module layout, naming, cache durations, how builders are shared between `src/` and `backend/`, test fixtures.
