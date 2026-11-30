import test from "node:test";
import assert from "node:assert/strict";
import { resolveSeoPage } from "../dist/seo/resolve.js";
import { buildSeoHead } from "../dist/seo/model.js";
import { createSeoFixture } from "./helpers/seo.mjs";

const resolve = (fixture, path) => resolveSeoPage(fixture.pool, path, fixture.site, fixture.clock);
const urls = (page) => page.items.map((item) => item.url);

test("resolves all ten public route kinds using active site and published DB content", async (t) => {
  const f = await createSeoFixture(t);
  const before = structuredClone(f.site);
  for (const [path, kind] of [
    ["/", "home"],
    ["/products", "products"],
    ["/products/paper", "productType"],
    ["/products/p-000", "product"],
    ["/collections", "collections"],
    ["/collections/stories", "collection"],
    ["/blog", "blog"],
    ["/blog/post-000", "article"],
    ["/about", "about"],
    ["/contact", "contact"],
  ]) {
    const page = await resolve(f, path + "?utm_source=untrusted&page=1");
    assert.equal(page.kind, kind, path);
    assert.equal(page.path, path);
    assert.equal(buildSeoHead(f.site, page).canonical, f.site.origin + path);
  }
  assert.equal((await resolve(f, "/about")).title, f.site.staticPages["/about"].title);
  const product = await resolve(f, "/products/p-000");
  assert.equal(product.title, "Product 000 · Paper" + f.site.titleSuffix);
  assert.equal(product.description, "Description 000");
  assert.equal(product.product.category, "Paper");
  assert.deepEqual(
    product.breadcrumbs.map((crumb) => crumb.url),
    ["/products", "/products/paper", "/products/p-000"],
  );
  assert.equal((await resolve(f, "/products/paper")).title, "Paper goods" + f.site.titleSuffix);
  const article = await resolve(f, "/blog/post-000");
  assert.equal(article.article.author, "Test author");
  assert.equal(article.article.datePublished, "2026-01-01T00:00:00.000Z");
  assert.equal(article.article.dateModified, undefined);
  assert.deepEqual(f.site, before);
});

test("type slug takes precedence, filtering uses stored code rather than URL slug", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query("UPDATE products SET slug=? WHERE slug=?", ["paper", "p-000"]);
  await f.pool.query("UPDATE products SET product_type=? WHERE slug=?", ["paper", "p-001"]);
  const type = await resolve(f, "/products/paper");
  assert.equal(type.kind, "productType");
  assert.deepEqual(urls(type), ["/products/paper"]);
  assert.equal(await resolve(f, "/products/paper-code"), null);
  await f.pool.query("UPDATE product_types SET active=0");
  assert.equal((await resolve(f, "/products/paper")).kind, "product");
});

test("missing staff author is an Organization, not a Person named after the site", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query(
    "UPDATE users SET display_name='' WHERE id=(SELECT author_id FROM posts WHERE slug='post-000')",
  );
  const page = await resolve(f, "/blog/post-000");
  const article = buildSeoHead(f.site, page).jsonLd.find((schema) => schema["@type"] === "Article");
  assert.deepEqual(article.author, { "@type": "Organization", name: f.site.name });
});

test("drafts, future posts and inactive taxonomy stay absent; due posts become public", async (t) => {
  const f = await createSeoFixture(t, { postCount: 3 });
  await f.pool.query("UPDATE products SET status='draft' WHERE slug='p-000'");
  await f.pool.query("UPDATE posts SET status='draft' WHERE slug='post-000'");
  await f.pool.query("UPDATE posts SET publish_at=? WHERE slug='post-001'", [
    new Date(+f.clock.now() + 1000),
  ]);
  await f.pool.query("UPDATE posts SET publish_at=? WHERE slug='post-002'", [f.clock.now()]);
  assert.equal(await resolve(f, "/products/p-000"), null);
  assert.equal(await resolve(f, "/blog/post-000"), null);
  assert.equal(await resolve(f, "/blog/post-001"), null);
  assert.equal((await resolve(f, "/blog/post-002")).kind, "article");
  assert.deepEqual(urls(await resolve(f, "/blog")), ["/blog/post-002"]);
  await f.pool.query("UPDATE product_types SET active=0");
  await f.pool.query("UPDATE product_categories SET active=0");
  assert.equal(await resolve(f, "/products/paper"), null);
  assert.equal(await resolve(f, "/collections/stories"), null);
  assert.deepEqual(urls(await resolve(f, "/collections")), []);
  assert.equal((await resolve(f, "/products/p-001")).kind, "product");
  f.clock.advance(1000);
  assert.equal((await resolve(f, "/blog/post-001")).kind, "article");
});

test("static routes survive empty content, and snapshot images never resurrect bundled-only records", async (t) => {
  const f = await createSeoFixture(t, { productCount: 0, postCount: 0 });
  await f.pool.query("DELETE FROM product_types");
  await f.pool.query("DELETE FROM product_categories");
  f.site.imageOverrides = {
    "product:bundled-only": "/old.webp",
    "article:bundled-only": "/old.jpg",
    "collection:bundled-only": "/old.webp",
  };
  for (const path of ["/", "/products", "/collections", "/blog", "/about", "/contact"])
    assert.ok(await resolve(f, path), path);
  for (const path of ["/products", "/collections", "/blog"])
    assert.deepEqual(urls(await resolve(f, path)), []);
  for (const path of [
    "/products/bundled-only",
    "/blog/bundled-only",
    "/collections/bundled-only",
    "/products/paper",
    "/unknown",
    "/admin",
    "/api-test",
    "/api/public/products",
    "/blog/missing",
  ])
    assert.equal(await resolve(f, path), null, path);
  assert.equal((await resolve(f, "/blog?page=999")).path, "/blog");
});

test("products describe initial newest 12, type/collection all matches, only blog keeps pages", async (t) => {
  const f = await createSeoFixture(t, { productCount: 15, postCount: 20 });
  const products = await resolve(f, "/products?page=2&utm_source=x");
  assert.equal(products.path, "/products");
  assert.equal(products.items.length, 12);
  assert.equal(products.items[0].url, "/products/p-014");
  assert.equal(products.items.at(-1).url, "/products/p-003");
  for (const path of ["/products/paper", "/collections/stories"]) {
    const page = await resolve(f, path + "?page=999");
    assert.equal(page.path, path);
    assert.equal(page.items.length, 15);
    assert.equal(page.items[0].url, "/products/p-000");
    assert.equal(buildSeoHead(f.site, page).canonical, f.site.origin + path);
  }
  assert.equal((await resolve(f, "/collections?page=2")).path, "/collections");
  const second = await resolve(f, "/blog?page=2&utm_source=x");
  assert.equal(second.path, "/blog?page=2");
  assert.equal(second.items.length, 9);
  assert.equal(second.items[0].url, "/blog/post-010");
  assert.equal(second.items.at(-1).url, "/blog/post-002");
  assert.equal(buildSeoHead(f.site, second).canonical, "https://example.test/blog?page=2");
  const last = await resolve(f, "/blog?page=999");
  assert.equal(last.path, "/blog?page=3");
  assert.equal(last.items.length, 2);
  for (const value of ["", "0", "-1", "x", "1.5", "Infinity", "999999999999999999999"])
    assert.equal((await resolve(f, "/blog?page=" + value)).path, "/blog", value);
  for (const value of ["02", "2.0", "2e0", "0x2"])
    assert.equal((await resolve(f, "/blog?page=" + value)).path, "/blog?page=2", value);
  assert.equal((await resolve(f, "/blog?page=2&page=3")).path, "/blog");
});

test("SEO overrides, localization fallback and namespaced images match current adapters", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query(
    "UPDATE products SET name='',name_en='English name',description='',short_description='Short copy',description_en='English copy',seo_title=' SEO product ',seo_description=' SEO copy ' WHERE slug='p-000'",
  );
  await f.pool.query(
    "UPDATE posts SET slug='p-000',seo_title=' SEO article ',seo_description=' Article copy ' WHERE slug='post-000'",
  );
  await f.pool.query("UPDATE product_categories SET slug='p-000'");
  await f.pool.query("UPDATE products SET collection='p-000'");
  f.site.imageOverrides = {
    "product:p-000": "/legacy-product.webp",
    "article:p-000": "/legacy-article.jpg",
    "collection:p-000": "/legacy-collection.webp",
  };
  const product = await resolve(f, "/products/p-000");
  assert.equal(product.title, "SEO product");
  assert.equal(product.description, "SEO copy");
  assert.equal(product.product.name, "English name");
  assert.equal(product.product.description, "Short copy");
  assert.deepEqual(product.product.images, ["/legacy-product.webp"]);
  assert.equal(product.image, "/legacy-product.webp");
  const article = await resolve(f, "/blog/p-000");
  assert.equal(article.title, "SEO article");
  assert.equal(article.description, "Article copy");
  assert.equal(article.image, "/legacy-article.jpg");
  assert.equal((await resolve(f, "/collections/p-000")).image, "/collection.webp");
  await f.pool.query("UPDATE product_categories SET image=NULL");
  assert.equal((await resolve(f, "/collections/p-000")).image, "/legacy-collection.webp");
  f.site.imageOverrides["product:p-000"] = "";
  assert.deepEqual((await resolve(f, "/products/p-000")).product.images, []);
  assert.equal((await resolve(f, "/products/p-000")).image, undefined);
  await f.pool.query("UPDATE products SET seo_title='',seo_description='' WHERE slug='p-000'");
  assert.equal(
    (await resolve(f, "/products/p-000")).title,
    "English name · Paper" + f.site.titleSuffix,
  );
  assert.equal((await resolve(f, "/products/p-000")).description, "Short copy");
});

test("missing post dates/covers and empty product descriptions remain unknown", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query(
    "UPDATE posts SET publish_at=NULL,image_id=NULL,cover_image_id=NULL,excerpt=NULL",
  );
  const article = await resolve(f, "/blog/post-000");
  assert.equal(article.image, undefined);
  assert.equal(article.article.datePublished, undefined);
  assert.equal(article.article.dateModified, undefined);
  assert.equal(article.description, "");
  await f.pool.query(
    "UPDATE products SET image_ids='[]',description='',description_en='',short_description=NULL",
  );
  const product = await resolve(f, "/products/p-000");
  assert.equal(product.description, "");
  assert.deepEqual(product.product.images, []);
  assert.equal(product.product.sku, undefined);
  assert.equal(product.updatedAt, undefined);
});

test("malformed tracking queries stay public; malformed blog page falls back to one", async (t) => {
  const f = await createSeoFixture(t, { postCount: 12 });
  for (const query of [
    "?utm_campaign=50%off",
    "?utm_campaign=hello\\there",
    "?utm_campaign=50 %off",
  ]) {
    const page = await resolve(f, "/products/p-000" + query);
    assert.equal(page?.kind, "product", query);
    assert.equal(page.path, "/products/p-000");
  }
  for (const query of ["?x=%zz", "?page=%zz", "?page=%32%zz"]) {
    const page = await resolve(f, "/blog" + query);
    assert.equal(page?.kind, "blog", query);
    assert.equal(page.path, "/blog");
  }
  assert.equal((await resolve(f, "/blog?x=%zz&page=2")).path, "/blog?page=2");
});

test("invalid/unknown paths return missing before DB access rather than throwing into future 404 rendering", async () => {
  let calls = 0;
  const pool = {
    query() {
      calls++;
      throw new Error("Must not query");
    },
  };
  for (const path of [
    "https://attacker.test/products/a",
    "//attacker.test/a",
    "/../a",
    "/%2e%2e/a",
    "/%252e%252e/a",
    "/products/a%2fb",
    "/products/a%5cb",
    "/products/%E0%A4%A",
    "/products/%00",
    "/products/%7f",
    "/blog/%zz?x=valid",
    "/products/\\a",
    "/products/\na",
    "/products/a/extra",
    "/unknown",
  ]) {
    assert.equal(
      await resolveSeoPage(
        pool,
        path,
        { origin: "https://example.test" },
        { now: () => new Date(0) },
      ),
      null,
      path,
    );
  }
  assert.equal(calls, 0);
});

test("encoded Unicode, trailing slash and SQL-looking slugs are handled without interpolation", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query("UPDATE products SET slug=?,name=? WHERE slug='p-000'", [
    "giấy",
    "</script><script>alert(1)</script>",
  ]);
  const page = await resolve(f, "/products/gi%E1%BA%A5y/?page=2");
  assert.equal(page.path, "/products/gi%E1%BA%A5y");
  assert.equal(page.product.name, "</script><script>alert(1)</script>");
  assert.equal(buildSeoHead(f.site, page).canonical, f.site.origin + page.path);
  assert.equal(await resolve(f, "/products/" + encodeURIComponent("x'OR'1'='1")), null);
  assert.equal((await resolve(f, "/about/?page=2")).path, "/about");
});

test("queried DB failures propagate rather than becoming missing content", async (t) => {
  const f = await createSeoFixture(t);
  await f.pool.query("DROP TABLE product_types");
  await assert.rejects(resolve(f, "/products/p-000"), (error) => error.code === "ER_NO_SUCH_TABLE");
});

test("renderer lists keep the same public-service cap, unlike future uncapped sitemap enumeration", async (t) => {
  const f = await createSeoFixture(t, { productCount: 501, postCount: 0 });
  const page = await resolve(f, "/products/paper");
  assert.equal(page.items.length, 500);
  assert.equal((await resolve(f, "/products")).items[0].url, "/products/p-499");
  assert.equal((await resolve(f, "/products/p-500")).kind, "product");
});
