import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createAuthFixture } from "./helpers/auth.mjs";

const directory = resolve("backend/content-migrations");

test("admin English inputs remain optional, strict, bounded and cannot replace required Vietnamese", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false, content: true });
  const { createApp } = await import("../dist/app.js");
  const { serve } = await import("./helpers/http.mjs");
  const base = await serve(
    t,
    createApp(
      { releaseId: "test", sourceSha: "test" },
      { db: f.pool, config: f.config, clock: f.clock, content: { schemaDirectory: directory } },
    ),
  );
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const write = (path, method, body) =>
    fetch(base + "/api" + path, {
      method,
      headers: {
        Authorization: `Bearer ${grant.accessToken}`,
        Origin: f.config.allowedOrigins[0],
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
      },
      body: JSON.stringify(body),
    });
  const input = {
    slug: "en-test",
    title: "Tiếng Việt",
    content: "<p>VI</p>",
    titleEn: "English",
    contentEn: JSON.stringify({ format: "html-v1", html: "<p>English.</p>" }),
  };
  const created = await write("/posts", "POST", input);
  assert.equal(created.status, 201);
  const post = await created.json();
  assert.equal(post.titleEn, "English");
  for (const html of [
    "<b>".repeat(6000),
    "<table><tr><td>".repeat(6000),
    "<p>Text</p>".repeat(1500),
    "<b/>".repeat(100),
    "<b></i>".repeat(100),
  ]) {
    for (const field of ["content", "contentEn"]) {
      const value = JSON.stringify({ format: "html-v1", html });
      assert.equal(
        (await write("/posts", "POST", { ...input, slug: "too-complex", [field]: value })).status,
        400,
        field + " create",
      );
      assert.equal(
        (await write(`/posts/${post.id}`, "PUT", { revision: post.revision, [field]: value }))
          .status,
        400,
        field + " update",
      );
    }
  }
  for (const excerpt of ["a".repeat(100000), "ế".repeat(21846)]) {
    assert.equal(
      (await write("/posts", "POST", { ...input, slug: "oversize-vi-excerpt", excerpt })).status,
      400,
    );
    assert.equal(
      (await write(`/posts/${post.id}`, "PUT", { revision: post.revision, excerpt })).status,
      400,
    );
  }
  const boundedExcerpt = await write("/posts", "POST", {
    ...input,
    slug: "bounded-vi-excerpt",
    excerpt: "ế".repeat(21845),
  });
  assert.equal(boundedExcerpt.status, 201);
  const large = await write("/posts", "POST", {
    ...input,
    slug: "large-bilingual",
    content: "<p>" + "VI story ".repeat(6000) + "</p>",
    contentEn: JSON.stringify({
      format: "html-v1",
      html: "<p>" + "English story ".repeat(6000) + "</p>",
    }),
  });
  assert.equal(large.status, 201);
  const largePost = await large.json();
  assert.equal(
    (
      await write("/posts", "POST", {
        ...input,
        slug: "above-envelope-budget",
        content: "x".repeat(524288),
      })
    ).status,
    413,
  );
  assert.equal(
    (
      await write(`/posts/${largePost.id}`, "PUT", {
        revision: largePost.revision,
        content: "<p>" + "VI edit ".repeat(6000) + "</p>",
        contentEn: input.contentEn,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await write("/content-categories", "POST", {
        slug: "too-large",
        name: "VI",
        nameEn: "x".repeat(20000),
      })
    ).status,
    413,
  );
  for (const field of ["title", "content"]) {
    const invalid = { ...input };
    delete invalid[field];
    assert.equal((await write("/posts", "POST", invalid)).status, 400);
  }
  for (const patch of [
    { titleEn: "x".repeat(256) },
    { seoTitleEn: "x".repeat(101) },
    { seoDescriptionEn: "x".repeat(321) },
    { titleEn: null },
    { nonsense: "x" },
  ])
    assert.equal(
      (await write(`/posts/${post.id}`, "PUT", { revision: post.revision, ...patch })).status,
      400,
    );
  assert.equal(
    (
      await write(`/posts/${post.id}`, "PUT", {
        revision: post.revision,
        excerptEn: "漢".repeat(22000),
      })
    ).status,
    400,
  );
  const cat = await write("/content-categories", "POST", {
    name: "Cảm hứng mới",
    slug: "new-inspiration",
    nameEn: "New inspiration",
  });
  assert.equal(cat.status, 201);
  assert.equal((await cat.json()).nameEn, "New inspiration");
  for (const value of [
    { slug: "no-vi", nameEn: "English" },
    { slug: "long-en", name: "VI", nameEn: "x".repeat(192) },
  ])
    assert.equal((await write("/content-categories", "POST", value)).status, 400);
  assert.equal(
    (await write("/product-categories", "POST", { name: "VI", slug: "no-flat-en", nameEn: "EN" }))
      .status,
    400,
  );
  const excessive = JSON.stringify({ format: "html-v1", html: "<b>".repeat(41) + "Giữ nguyên" });
  await f.pool.query("UPDATE posts SET content=?,content_en=? WHERE id=?", [
    excessive,
    excessive,
    post.id,
  ]);
  const metadataResponse = await write(`/posts/${post.id}`, "PUT", {
    revision: post.revision,
    title: "Sửa tiêu đề",
  });
  assert.equal(metadataResponse.status, 200);
  const metadata = await metadataResponse.json();
  assert.equal(metadata.content, excessive);
  assert.equal(metadata.contentEn, excessive);
  const fixed = JSON.stringify({ format: "html-v1", html: "<p>Đã sửa nội dung</p>" });
  const repairResponse = await write(`/posts/${post.id}`, "PUT", {
    revision: metadata.revision,
    content: fixed,
    contentEn: fixed,
  });
  assert.equal(repairResponse.status, 200);
  const repaired = await repairResponse.json();
  assert.equal(repaired.content, fixed);
  assert.equal(repaired.contentEn, fixed);
});

test("content admin API requires auth, serves authorized lists and 404s unknown ids", async (t) => {
  const f = await createAuthFixture(t);
  const { migrateContent } = await import("../dist/content/schema.js");
  await migrateContent(f.pool, directory);
  const { createApp } = await import("../dist/app.js");
  const { serve } = await import("./helpers/http.mjs");
  const base = await serve(
    t,
    createApp(
      { releaseId: "test", sourceSha: "test" },
      {
        db: f.pool,
        config: f.config,
        clock: f.clock,
        content: { schemaDirectory: directory },
      },
    ),
  );
  const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword });
  const authHeaders = { Authorization: `Bearer ${grant.accessToken}` };
  const list = (path) =>
    fetch(base + "/api" + path, {
      method: "GET",
      headers: authHeaders,
    });
  const write = (path, method, body) =>
    fetch(base + "/api" + path, {
      method,
      headers: {
        ...authHeaders,
        Origin: f.config.allowedOrigins[0],
        "Content-Type": "application/json",
        "X-Bibi-Request": "1",
      },
      body: JSON.stringify(body),
    });

  for (const path of [
    "/customers",
    "/posts",
    "/products",
    "/product-categories",
    "/product-types",
    "/content-categories",
  ])
    assert.equal((await fetch(base + "/api" + path)).status, 401, `${path} unauthenticated`);

  // Lists must accept the frontend admin client's exact query shape
  // (page/size/q/sort=<field>/dir/<f_key> filters) without a 400.
  for (const path of [
    "/customers",
    "/posts",
    "/products",
    "/product-categories",
    "/product-types",
    "/content-categories",
  ]) {
    const response = await list(
      `${path}?page=1&size=10&q=test&sort=name&dir=asc&f_status=published`,
    );
    assert.equal(response.status, 200, path);
    const body = await response.json();
    assert.equal(body.total, 0, path);
    assert.deepEqual(body.items, [], path);
  }

  assert.equal((await list("/customers/00000000-0000-4000-8000-000000000000")).status, 404);

  // Product types and collections first: a product may only name existing ones.
  const type = await write("/product-types", "POST", {
    code: "book",
    name: "Sách",
    slug: "books",
    translations: { vi: { name: "Sách", plural: "Sách" }, en: { name: "Book" } },
    image: "/catalogue/book.webp",
  });
  assert.equal(type.status, 201);
  const typeBody = await type.json();
  assert.equal(typeBody.code, "book");
  assert.deepEqual(typeBody.translations.en, { name: "Book" });
  assert.equal(
    (await write("/product-types", "POST", { code: "Book 2", name: "X", slug: "x" })).status,
    400,
    "a code is a lowercase slug",
  );
  assert.equal(
    (
      await write(`/product-types/${typeBody.id}`, "PUT", {
        revision: typeBody.revision,
        code: "novel",
      })
    ).status,
    400,
    "a code cannot be changed",
  );
  const typeUpdate = await write(`/product-types/${typeBody.id}`, "PUT", {
    revision: typeBody.revision,
    slug: "sach",
    position: 2,
  });
  assert.equal(typeUpdate.status, 200);
  assert.equal((await typeUpdate.json()).slug, "sach");
  assert.equal(
    (await write("/product-types", "POST", { code: "notebook", name: "Sổ", slug: "notebooks" }))
      .status,
    201,
  );
  for (const [slug, name] of [
    ["featured", "Nổi bật"],
    ["motivation", "Động lực"],
  ]) {
    const category = await write("/product-categories", "POST", {
      name,
      slug,
      translations: { en: { name: slug, intro: "Intro" } },
      image: `/catalogue/${slug}.webp`,
    });
    assert.equal(category.status, 201);
    assert.equal((await category.json()).image, `/catalogue/${slug}.webp`);
  }
  assert.equal(
    (
      await write("/content-categories", "POST", {
        name: "Tin",
        slug: "tin",
        image: "/x.webp",
      })
    ).status,
    400,
    "content categories have no image",
  );
  assert.equal(
    (await write("/product-categories", "POST", { name: "Dài", slug: "a".repeat(51) })).status,
    400,
    "a collection slug must fit the column a product stores it in",
  );
  assert.equal(
    (await write("/content-categories", "POST", { name: "Dài", slug: "a".repeat(51) })).status,
    201,
  );
  const unknownType = await write("/products", "POST", {
    productCode: "1000",
    name: "Sản phẩm",
    slug: "san-pham-0",
    description: "<p>Mô tả</p>",
    productType: "books",
    collection: "featured",
  });
  assert.equal(unknownType.status, 400);
  assert.deepEqual((await unknownType.json()).error.details, [
    { field: "productType", message: "Giá trị không tồn tại" },
  ]);

  // A non-digit productCode must be rejected with 400 (spec §2).
  const badProduct = await write("/products", "POST", {
    productCode: "abc-1",
    name: "Sản phẩm",
    slug: "san-pham",
    description: "<p>Mô tả</p>",
    productType: "book",
    collection: "featured",
  });
  assert.equal(badProduct.status, 400, "non-digit productCode is rejected");

  // A valid product with status=published is returned by the f_status filter.
  const created = await write("/products", "POST", {
    productCode: "1001",
    name: "Sản phẩm",
    slug: "san-pham",
    description: "<p>Mô tả</p>",
    productType: "book",
    collection: "featured",
    status: "published",
  });
  assert.equal(created.status, 201, "valid product is created");

  const published = await (await list("/products?page=1&size=10&f_status=published")).json();
  assert.equal(published.total, 1);
  assert.equal(published.items[0].productCode, "1001");
  assert.equal(published.items[0].seoTitleEn, "");
  assert.equal(published.items[0].seoDescriptionEn, "");

  const drafts = await (await list("/products?page=1&size=10&f_status=draft")).json();
  assert.equal(drafts.total, 0);

  const searched = await (
    await list(`/products?page=1&size=10&q=${encodeURIComponent("phẩm")}`)
  ).json();
  assert.equal(searched.total, 1);
  assert.equal(searched.items[0].productCode, "1001");

  // New v9 fields round-trip through the Zod schemas and are echoed back.
  const productV9 = await write("/products", "POST", {
    productCode: "1002",
    name: "Sản phẩm song ngữ",
    slug: "san-pham-song-ngu",
    description: "<p>Mô tả</p>",
    productType: "notebook",
    collection: "motivation",
    nameEn: "Bilingual product",
    descriptionEn: "English description",
    shortDescriptionEn: "Short English description",
    seoTitleEn: "T".repeat(100),
    seoDescriptionEn: "D".repeat(320),
    dimensions: "15 x 21 cm",
    materialVi: "Giấy mỹ thuật",
    materialEn: "Fine paper",
    formatVi: "Bìa cứng",
    formatEn: "Hardcover",
    occasion: "tet",
    featured: true,
    sortOrder: 7,
    imageAltVi: "Ảnh song ngữ",
    imageAltEn: "Bilingual image",
  });
  assert.equal(productV9.status, 201, "product with v9 fields is created");
  const productV9Body = await productV9.json();
  assert.equal(productV9Body.nameEn, "Bilingual product");
  assert.equal(productV9Body.seoTitleEn, "T".repeat(100));
  assert.equal(productV9Body.seoDescriptionEn, "D".repeat(320));
  assert.equal(productV9Body.shortDescriptionEn, "Short English description");
  assert.equal(productV9Body.descriptionEn, "English description");
  assert.equal(productV9Body.materialEn, "Fine paper");
  assert.equal(productV9Body.featured, true);
  assert.equal(productV9Body.sortOrder, 7);
  assert.deepEqual(productV9Body.attributes, {
    dimensions: "15 x 21 cm",
    material: { vi: "Giấy mỹ thuật", en: "Fine paper" },
    format: { vi: "Bìa cứng", en: "Hardcover" },
    occasion: "tet",
  });
  const withAttributes = await write(`/products/${productV9Body.id}`, "PUT", {
    revision: productV9Body.revision,
    attributes: { pages: "120", binding: "Khâu chỉ" },
  });
  assert.equal(withAttributes.status, 200);
  const withAttributesBody = await withAttributes.json();
  assert.deepEqual(withAttributesBody.attributes, { pages: "120", binding: "Khâu chỉ" });
  assert.equal(withAttributesBody.pages, "120");
  assert.equal(withAttributesBody.seoTitleEn, productV9Body.seoTitleEn);
  assert.equal(withAttributesBody.seoDescriptionEn, productV9Body.seoDescriptionEn);
  assert.deepEqual(await (await list(`/products/${productV9Body.id}`)).json(), withAttributesBody);
  for (const [field, limit] of [
    ["seoTitleEn", 100],
    ["seoDescriptionEn", 320],
  ]) {
    for (const value of ["x".repeat(limit + 1), 3, null, {}, []]) {
      assert.equal(
        (
          await write("/products", "POST", {
            productCode: "9800",
            name: "Invalid",
            slug: "invalid-seo",
            description: "Invalid",
            productType: "notebook",
            collection: "motivation",
            [field]: value,
          })
        ).status,
        400,
        `${field} create ${JSON.stringify(value)}`,
      );
      assert.equal(
        (
          await write(`/products/${productV9Body.id}`, "PUT", {
            revision: withAttributesBody.revision,
            [field]: value,
          })
        ).status,
        400,
        `${field} update ${JSON.stringify(value)}`,
      );
    }
  }
  const clear = await write(`/products/${productV9Body.id}`, "PUT", {
    revision: withAttributesBody.revision,
    seoTitleEn: "",
  });
  assert.equal(clear.status, 200);
  const cleared = await clear.json();
  assert.equal(cleared.seoTitleEn, "");
  assert.equal(cleared.seoDescriptionEn, "D".repeat(320));
  assert.equal(cleared.descriptionEn, productV9Body.descriptionEn);
  assert.equal(cleared.shortDescriptionEn, productV9Body.shortDescriptionEn);
  assert.equal(
    (
      await write(`/products/${productV9Body.id}`, "PUT", {
        revision: withAttributesBody.revision,
        seoTitleEn: "stale",
      })
    ).status,
    409,
  );
  const user = await f.auth.login({ username: "user01", password: f.secrets.userPassword });
  const denied = await fetch(base + `/api/products/${productV9Body.id}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${user.accessToken}`,
      Origin: f.config.allowedOrigins[0],
      "Content-Type": "application/json",
      "X-Bibi-Request": "1",
    },
    body: JSON.stringify({ revision: cleared.revision, seoTitleEn: "forbidden" }),
  });
  assert.equal(denied.status, 403);
  assert.deepEqual(await (await list(`/products/${productV9Body.id}`)).json(), cleared);
  assert.equal(withAttributesBody.occasion, null);
  assert.equal(
    (
      await write(`/products/${productV9Body.id}`, "PUT", {
        revision: withAttributesBody.revision,
        attributes: { pages: 120 },
      })
    ).status,
    400,
    "an attribute is text or a vi/en pair",
  );

  const postV9 = await write("/posts", "POST", {
    slug: "bai-v9",
    title: "Bài v9",
    content: "<p>Nội dung</p>",
    readTime: "5 phút đọc",
    coverImageId: "journal-cover-v9",
  });
  assert.equal(postV9.status, 201, "post with v9 fields is created");
  const postV9Body = await postV9.json();
  assert.equal(postV9Body.readTime, "5 phút đọc");
  assert.equal(postV9Body.coverImageId, "journal-cover-v9");
});
