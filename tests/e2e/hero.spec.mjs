import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { buildRelease } from "../../scripts/build.mjs";
import { startHeroArtifact } from "./helpers/hero-artifact.mjs";
import {
  HOME_HERO_BLOCK_ID as blockId,
  heroDefaults,
} from "../../backend/dist/homepage/definitions.js";

test(
  "hero HTTP lifecycle, schedule, cold heads, all fifteen layout/viewport cases and real admin preview",
  { timeout: 240000 },
  async (t) => {
    const artifactDir = process.env.BIBI_HERO_TEST_ARTIFACT ?? (await buildRelease()).bundleDir;
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    const path = `/homepage/blocks/${blockId}`,
      req = app.request;
    const headers = async () => {
      const result = [];
      for (const locale of ["", "/en"]) {
        const url = app.baseUrl + locale + "/",
          r = await fetch(url),
          html = await r.text(),
          head = await fetch(url, { method: "HEAD" });
        assert.equal(r.status, 200);
        assert.equal(head.status, 200);
        result.push(html.slice(html.indexOf("<head>"), html.indexOf("</head>") + 7));
      }
      return result;
    };
    const before = await headers();
    assert.deepEqual((await req("/public/homepage")).blocks, []);
    const input = {
      blockId,
      title: "Hero Việt",
      titleEn: "English hero",
      imageDesktop: "/catalogue/about-brand-world.webp",
      imageTablet: "/catalogue/about-product-table.webp",
      imageMobile: "/catalogue/card-hue.webp",
      active: true,
      primaryText: "Khám phá",
      primaryTextEn: "Explore",
      primaryUrl: "/products",
      alt: "Ảnh Việt",
      altEn: "English image",
    };
    let row = await req("/hero-slides", "POST", input),
      block = await req(path);
    block = await req(path, "PUT", {
      settings: heroDefaults,
      enabled: true,
      position: 0,
      revision: block.revision,
    });
    row = await req(`/hero-slides/${row.id}`, "PUT", { revision: row.revision, titleEn: "" });
    assert.equal(row.titleEn, "");
    row = await req(`/hero-slides/${row.id}/archive`, "POST", { revision: row.revision });
    assert.equal((await req("/public/homepage")).blocks.length, 0);
    row = await req(`/hero-slides/${row.id}/restore`, "POST", { revision: row.revision });
    const duplicate = await req(`/hero-slides/${row.id}/duplicate`, "POST", {
      revision: row.revision,
    });
    assert.equal(duplicate.active, false);
    let bulk = await req("/hero-slides/bulk", "POST", {
      action: "enable",
      records: [{ id: duplicate.id, revision: duplicate.revision }],
    });
    assert.equal(bulk.updated, 1);
    block = await req(path);
    await req("/hero-slides/reorder", "PUT", {
      blockId,
      revision: block.revision,
      ids: [duplicate.id, row.id],
    });
    const copy = await req(`/hero-slides/${duplicate.id}`);
    bulk = await req("/hero-slides/bulk", "POST", {
      action: "delete",
      records: [{ id: copy.id, revision: copy.revision }],
    });
    assert.equal(bulk.updated, 1);
    row = await req(`/hero-slides/${row.id}`);
    row = await req(`/hero-slides/${row.id}`, "PUT", {
      revision: row.revision,
      publishAt: "2026-12-06T12:01:00Z",
      expireAt: "2026-12-06T12:02:00Z",
    });
    assert.equal((await req("/public/homepage")).blocks.length, 0);
    app.clock.advance(60000);
    assert.equal((await req("/public/homepage")).blocks[0].slides[0].id, row.id);
    app.clock.advance(60000);
    assert.equal((await req("/public/homepage")).blocks.length, 0);
    row = await req(`/hero-slides/${row.id}`, "PUT", {
      revision: row.revision,
      publishAt: null,
      expireAt: null,
    });
    assert.deepEqual(await headers(), before);
    const second = await req("/hero-slides", "POST", {
      ...input,
      title: "Hero hai",
      titleEn: "Second hero",
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ reducedMotion: "reduce" }),
      errors = [],
      knownBaselineErrors = [];
    page.on("pageerror", (e) => {
      const pathname = new URL(page.url()).pathname;
      if (
        ["/", "/en/", "/en"].includes(pathname) &&
        e.message === "Transition was aborted because of invalid state. Animation start failed" &&
        !e.stack
      )
        knownBaselineErrors.push({ pathname, message: e.message });
      else errors.push({ pathname, message: e.message, stack: e.stack });
    });
    const cases = [],
      out = resolve(process.env.HERO_EVIDENCE ?? "../hero-slider-evidence");
    await mkdir(out, { recursive: true });
    for (const layout of ["split", "fullwidth", "center", "showcase", "editorial"]) {
      block = await req(path);
      await req(path, "PUT", {
        revision: block.revision,
        position: 0,
        enabled: true,
        settings: { ...heroDefaults, layout },
      });
      for (const width of [1920, 768, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        const media = [];
        const listener = (r) => {
          if (r.resourceType() === "image") media.push(r.url());
        };
        page.on("request", listener);
        await page.goto(app.baseUrl + "/en/");
        await page.getByRole("heading", { name: "Hero Việt", exact: true }).waitFor();
        await page.locator("[data-hero-block-id] img").evaluate((img) => img.decode());
        assert.equal(await page.locator("[data-hero-block-id] h1").getAttribute("lang"), "vi");
        const size = await page.evaluate(() => ({
          inner: innerWidth,
          scroll: document.documentElement.scrollWidth,
          src: document.querySelector("[data-hero-block-id] img").currentSrc,
          rect: document.querySelector("[data-hero-block-id] img").getBoundingClientRect().toJSON(),
        }));
        assert(size.scroll <= size.inner, `${layout}/${width} overflow`);
        assert(size.rect.height > 0 && size.rect.width > 0);
        assert(
          size.src.includes(
            width < 640 ? "card-hue" : width < 1024 ? "about-product-table" : "about-brand-world",
          ),
        );
        assert(media.some((url) => url === size.src));
        assert.equal(
          await page.getByRole("link", { name: "Explore", exact: true }).getAttribute("href"),
          "/en/products",
        );
        await page.getByRole("button", { name: "Next slide", exact: true }).click();
        await page.getByRole("heading", { name: "Second hero", exact: true }).waitFor();
        await page.getByRole("button", { name: "Previous slide", exact: true }).click();
        await page.getByRole("heading", { name: "Hero Việt", exact: true }).waitFor();
        const stable = await page.locator("[data-hero-block-id] img").boundingBox();
        assert(Math.abs(stable.width - size.rect.width) < 0.01);
        assert(Math.abs(stable.height - size.rect.height) < 0.01);
        await page.screenshot({
          path: join(out, `task-13-${layout}-${width}.png`),
          fullPage: true,
        });
        cases.push({ layout, width, src: new URL(size.src).pathname, frame: size.rect });
        page.off("request", listener);
      }
    }
    const latestSecond = await req(`/hero-slides/${second.id}`);
    await req(`/hero-slides/${second.id}`, "DELETE", { revision: latestSecond.revision });
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.goto(app.baseUrl + "/admin/homepage/hero");
    await page.getByLabel("Tên tài khoản").fill("admin");
    await page.getByLabel("Mật khẩu", { exact: true }).fill(app.secrets.masterPassword);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    await page.getByRole("link", { name: "Hero Việt", exact: true }).click();
    await page.getByRole("tab", { name: "English", exact: true }).click();
    await page.getByLabel("Tiêu đề (EN)", { exact: true }).fill("Unsaved future draft");
    await page.getByRole("button", { name: "Xem trước 390", exact: true }).click();
    const frame = page.frameLocator("iframe");
    await frame.getByRole("heading", { name: "Unsaved future draft", exact: true }).waitFor();
    assert.equal(await frame.locator("body").evaluate(() => innerWidth), 390);
    assert.equal(await frame.getByText("BiBi Admin", { exact: true }).count(), 0);
    assert.equal((await req(`/hero-slides/${row.id}`)).titleEn, "");
    await page.getByLabel("Tiêu đề (EN)", { exact: true }).fill("");
    await page.getByRole("button", { name: "Lưu trang chiếu", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Đã lưu" }).waitFor();
    await page.goto(app.baseUrl + "/admin/homepage/hero/layout");
    await page
      .getByRole("region", { name: "Chia đôi", exact: true })
      .getByRole("button", { name: "Xem trước", exact: true })
      .click();
    await page
      .frameLocator("iframe")
      .getByRole("heading", { name: "Hero Việt", exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
    await writeFile(
      join(out, "task-13-e2e.json"),
      JSON.stringify(
        { cases, headsUnchanged: true, lifecycle: true, admin: true, errors, knownBaselineErrors },
        null,
        2,
      ),
    );
    console.log(
      "HERO_CROSS_SURFACE_OK layouts=5 viewports=3 cases=15; real HTTP lifecycle; exact schedule boundaries; GET/HEAD heads; EN clear/fallback; selected media; frames/no overflow; real admin unsaved preview/no writes",
    );
  },
);
