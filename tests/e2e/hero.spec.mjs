import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { buildRelease } from "../../scripts/build.mjs";
import { startHeroArtifact } from "./helpers/hero-artifact.mjs";
import { assertHeroTransitions } from "./helpers/hero-transitions.mjs";
import { assertHeroDesigner } from "./helpers/hero-designer.mjs";
import {
  HOME_HERO_BLOCK_ID as blockId,
  heroDefaults,
} from "../../backend/dist/homepage/definitions.js";

let builtArtifact;
test(
  "slide designer saves draft design and renders custom at desktop and narrow widths",
  { timeout: 180000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    await assertHeroDesigner({
      app,
      blockId,
      heroDefaults,
      out: process.env.HERO_DESIGNER_EVIDENCE,
    });
  },
);
const artifact = () =>
  (builtArtifact ??= process.env.BIBI_HERO_TEST_ARTIFACT
    ? Promise.resolve(process.env.BIBI_HERO_TEST_ARTIFACT)
    : buildRelease().then((release) => release.bundleDir));

test(
  "hero transitions have no blank or restarted image-opacity frames",
  { timeout: 900000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    await assertHeroTransitions({
      app,
      blockId,
      heroDefaults,
      artifactDir,
      out: process.env.HERO_TRANSITION_EVIDENCE,
    });
  },
);

test(
  "overflowing Halo dots follow keyboard wrap with visible focused selection",
  { timeout: 180000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (let i = 0; i < 12; i++)
      await app.request("/hero-slides", "POST", {
        blockId,
        active: true,
        title: `Thiệp ${i + 1}`,
        imageDesktop: "/catalogue/greeting-cards-main.jpg",
        alt: "Thiệp giấy",
      });
    for (const layout of ["classic", "split", "fullwidth", "center", "showcase", "editorial"]) {
      const block = await app.request(`/homepage/blocks/${blockId}`);
      await app.request(`/homepage/blocks/${blockId}`, "PUT", {
        revision: block.revision,
        enabled: true,
        position: 0,
        settings: { ...heroDefaults, layout },
      });
      const page = await browser.newPage({
        viewport: { width: 320, height: 700 },
        locale: "vi-VN",
      });
      await page.goto(app.baseUrl + "/");
      const dots = page.locator(".hero-dot");
      await dots.first().click();
      await dots.first().focus();
      assert(await page.locator(".hero-dots").evaluate((el) => el.scrollWidth > el.clientWidth));
      for (const [key, target] of [
        ["ArrowLeft", dots.last()],
        ["ArrowRight", dots.first()],
      ]) {
        await page.keyboard.press(key);
        const state = await target.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            group = el.parentElement.getBoundingClientRect();
          return {
            selected: el.getAttribute("aria-current"),
            focused: document.activeElement === el,
            visible: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
            left: r.left,
            right: r.right,
            groupLeft: group.left,
            groupRight: group.right,
            scrollLeft: el.parentElement.scrollLeft,
          };
        });
        console.log("HALO_OVERFLOW_WRAP", layout, key, JSON.stringify(state));
        assert.equal(state.selected, "true");
        assert(
          state.focused && state.visible,
          `${layout}: keyboard wrap focuses and reveals the active dot`,
        );
      }
      await page.close();
    }
    console.log(
      "HALO_OVERFLOW_WRAP_OK 12 real slides; six layouts; 320px; first/last wrap focus and hit tests",
    );
  },
);

test(
  "focused pause clears centered CTAs in all six mobile layouts",
  { timeout: 180000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (let i = 0; i < 2; i++)
      await app.request("/hero-slides", "POST", {
        blockId,
        active: true,
        title: "Quà tặng",
        description: "Một món quà nhỏ.",
        imageDesktop: "/catalogue/greeting-cards-main.jpg",
        alt: "Thiệp giấy",
        primaryText: "Khám phá bộ sưu tập",
        primaryUrl: "/products",
      });
    for (const layout of ["classic", "split", "fullwidth", "center", "showcase", "editorial"]) {
      const block = await app.request(`/homepage/blocks/${blockId}`);
      await app.request(`/homepage/blocks/${blockId}`, "PUT", {
        revision: block.revision,
        position: 0,
        enabled: true,
        settings: { ...heroDefaults, layout, alignH: "center", alignV: "center" },
      });
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        locale: "vi-VN",
      });
      await page.goto(app.baseUrl + "/");
      await page.locator(".hero-dot").last().focus();
      await page.keyboard.press("Tab");
      const pause = page.locator(".hero-pause");
      const hit = await pause.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          focused: el === document.activeElement && el.matches(":focus-visible"),
          unobscured: el.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          ),
          width: rect.width,
          height: rect.height,
        };
      });
      assert(
        hit.focused && hit.unobscured && hit.width >= 44 && hit.height >= 44,
        `${layout}: focused pause is visible above copy`,
      );
      await page.keyboard.press("Space");
      assert.equal(await pause.innerText(), "Phát");
      await pause.evaluate((el) => el.blur());
      const cta = page.getByRole("link", { name: "Khám phá bộ sưu tập", exact: true }).first();
      await cta.scrollIntoViewIfNeeded();
      assert(
        await cta.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }),
        `${layout}: copy CTA remains above the photograph`,
      );
      await page.close();
    }
    console.log(
      "HERO_FOCUSED_PAUSE_OK six layouts; 390x844 short centered copy; keyboard focus label hit-test; persistent pause; CTA unobscured",
    );
  },
);

test(
  "admin imports defaults after saving layout on an empty block",
  { timeout: 180000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({
      reducedMotion: "reduce",
      locale: "vi-VN",
      viewport: { width: 1440, height: 1050 },
    });
    const page = await context.newPage();
    const out = resolve(process.env.HERO_EVIDENCE ?? "../classic-hero-evidence", "import");
    await mkdir(out, { recursive: true });
    await page.goto(app.baseUrl + "/admin/homepage/hero/layout");
    await page.getByLabel("Tên tài khoản").fill("admin");
    await page.getByLabel("Mật khẩu", { exact: true }).fill(app.secrets.masterPassword);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/homepage/blocks/" + blockId),
    );
    await page
      .getByRole("region", { name: "Chia đôi", exact: true })
      .getByRole("button", { name: "Áp dụng", exact: true })
      .click();
    assert.equal((await saved).status(), 200);
    assert.equal((await app.request(`/hero-slides?blockId=${blockId}`)).total, 0);
    assert.equal((await app.request(`/homepage/blocks/${blockId}`)).settings.layout, "split");
    assert.deepEqual((await app.request("/public/homepage")).blocks, []);
    await page.goto(app.baseUrl + "/admin/homepage/hero");
    const button = page.getByRole("button", { name: "Nhập hero mặc định", exact: true });
    await button.waitFor();
    await page.screenshot({ path: join(out, "button.png"), fullPage: true });
    await button.click();
    await page.getByRole("dialog").waitFor();
    assert.match(
      await page.getByRole("dialog").innerText(),
      /Tạo 5 trang chiếu mặc định.*Classic.*bật khối Hero/s,
    );
    await page.screenshot({ path: join(out, "confirmation.png"), fullPage: true });
    const imported = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/default-import"),
    );
    await page.getByRole("button", { name: "Xác nhận", exact: true }).click();
    assert.equal((await imported).status(), 201);
    await page.getByRole("status").filter({ hasText: "Đã nhập 5 trang chiếu" }).waitFor();
    await page.locator('a[href$="/edit"]').nth(4).waitFor();
    assert.equal(await page.locator('a[href$="/edit"]').count(), 5);
    assert.equal(await button.count(), 0);
    await page.screenshot({ path: join(out, "five-slides.png"), fullPage: true });
    const homepage = await app.request("/public/homepage");
    assert.equal(homepage.blocks[0].settings.layout, "classic");
    assert.equal(homepage.blocks[0].settings.arrows, true);
    assert.equal(homepage.blocks[0].slides.length, 5);
    const publicPage = await context.newPage();
    await publicPage.goto(app.baseUrl + "/");
    await publicPage.getByRole("button", { name: "Ảnh 5", exact: true }).waitFor();
    await publicPage.locator("main h1").filter({ hasText: "Little things," }).waitFor();
    console.log(
      "DEFAULT_HERO_IMPORT_OK empty saved block→confirmed admin import→five active Classic slides on public homepage; evidence button/dialog/list",
    );
  },
);

test(
  "hero HTTP lifecycle, schedule, cold heads, all fifteen layout/viewport cases and real admin preview",
  { timeout: 240000 },
  async (t) => {
    const artifactDir = await artifact();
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
        await page.waitForFunction(
          () => document.querySelectorAll("[data-hero-block-id] img").length === 1,
        );
        const stable = await page.locator("[data-hero-effect] img").boundingBox();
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
    await page.goto(app.baseUrl + "/en/");
    await page.getByRole("heading", { name: "Hero Việt", exact: true }).waitFor();
    assert.equal(await page.locator("[data-hero-controls]").count(), 0);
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

test(
  "admin Classic effects/alignment and Classic-to-Split settings reach public homepage; disabled slides restore legacy",
  { timeout: 300000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    const { seedContent } = await import("../../backend/dist/content/seed.js");
    const generated = await import("../../backend/dist/content/homepage-hero.generated.js");
    const homepageHero = generated.default.default ?? generated.default;
    await seedContent(app.pool, {
      ...JSON.parse(await readFile(join(artifactDir, "backend/content-seed.json"), "utf8")),
      homepageHero,
    });
    const original = await app.request("/public/homepage");
    assert.equal(original.blocks[0].settings.layout, "classic");
    assert.equal(original.blocks[0].slides.length, 5);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ reducedMotion: "reduce", locale: "vi-VN" });
    const page = await context.newPage(),
      publicPage = await context.newPage();
    const out = resolve(process.env.HERO_EVIDENCE ?? "../classic-hero-evidence");
    await mkdir(out, { recursive: true });
    for (const locale of ["vi", "en"]) {
      for (const width of [1920, 768, 390]) {
        await publicPage.setViewportSize({ width, height: 1000 });
        await publicPage.goto(app.baseUrl + (locale === "en" ? "/en/" : "/"));
        await publicPage.locator("main h1").filter({ hasText: "Little things," }).waitFor();
        await publicPage
          .locator("main section")
          .first()
          .locator("img")
          .first()
          .evaluate((image) => image.decode());
        await publicPage.evaluate(() => document.fonts.ready);
        await publicPage.screenshot({
          path: join(out, `classic-${locale}-${width}.png`),
          fullPage: true,
        });
      }
    }
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.goto(app.baseUrl + "/admin/homepage/hero");
    await page.getByLabel("Tên tài khoản").fill("admin");
    await page.getByLabel("Mật khẩu", { exact: true }).fill(app.secrets.masterPassword);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    await page.locator('a[href$="/edit"]').first().waitFor();
    assert.equal(await page.locator('a[href$="/edit"]').count(), 5);
    await page.screenshot({ path: join(out, "admin-five-slides.png"), fullPage: true });
    const first = original.blocks[0].slides[0];
    await page.goto(app.baseUrl + "/admin/homepage/hero/" + first.id + "/edit");
    await page.getByLabel("Tiêu đề (VI)", { exact: true }).waitFor();
    assert.equal(await page.locator('textarea[name="title"]').inputValue(), first.title);
    await page.screenshot({ path: join(out, "admin-slide-1.png"), fullPage: true });
    await page.goto(app.baseUrl + "/admin/homepage/hero/layout");
    const classic = page.getByRole("region", { name: "Classic", exact: true });
    await classic.waitFor();
    for (const label of ["Hiệu ứng", "Căn ngang", "Căn dọc"])
      assert(await page.getByLabel(label).isEnabled());
    await page.getByLabel("Hiệu ứng").selectOption("zoom");
    await page.getByLabel("Căn ngang").selectOption("right");
    await page.getByLabel("Căn dọc").selectOption("bottom");
    const classicSaved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/homepage/blocks/" + blockId),
    );
    await page.getByRole("button", { name: "Lưu giao diện", exact: true }).click();
    assert.equal((await classicSaved).status(), 200);
    await page.getByRole("status").filter({ hasText: "Đã lưu bố cục" }).waitFor();
    const classicSettings = (await app.request("/homepage/blocks/" + blockId)).settings;
    assert.equal(classicSettings.layout, "classic");
    assert.equal(classicSettings.effect, "zoom");
    assert.equal(classicSettings.alignH, "right");
    assert.equal(classicSettings.alignV, "bottom");
    await classic.getByRole("button", { name: "Xem trước", exact: true }).click();
    for (const [width, label] of [
      [390, "Điện thoại 390"],
      [768, "Máy tính bảng 768"],
    ]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      const preview = page.frameLocator("iframe");
      await preview.locator("h1").waitFor();
      await preview
        .locator("[data-hero-image] img")
        .first()
        .evaluate((image) => image.decode());
      await preview.locator("main").evaluate(() => document.fonts.ready);
      const heights = [];
      for (let sample = 0; sample < 8; sample++) {
        await page.waitForTimeout(200);
        heights.push(Number(await page.locator("iframe").getAttribute("height")));
      }
      assert(
        Math.max(...heights.slice(-4)) - Math.min(...heights.slice(-4)) <= 2,
        `${width}: preview height converges`,
      );
      const height = heights.at(-1);
      assert(height > 500 && height < 2500, `${width}: preview remains bounded, not at size cap`);
      const content = await preview.locator("main").evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        imageBottom: element.querySelector("[data-hero-image]").getBoundingClientRect().bottom,
        viewport: innerHeight,
      }));
      assert(
        Math.abs(content.height - height) <= 2,
        `${width}: reported height includes all content`,
      );
      assert(content.imageBottom <= content.viewport + 2, `${width}: image stays in preview frame`);
      await page
        .locator("iframe")
        .screenshot({ path: join(out, `classic-preview-stable-${width}.png`) });
    }
    await page.getByRole("button", { name: "Đóng xem trước", exact: true }).click();
    await publicPage.emulateMedia({ reducedMotion: "no-preference" });
    await publicPage.goto(app.baseUrl + "/");
    await publicPage.locator('[data-hero-motion="zoom"]').waitFor();
    await publicPage.locator('[data-hero-effect="zoom"]').waitFor();
    const copy = publicPage.locator("main h1").locator("..");
    assert.equal(await copy.evaluate((element) => getComputedStyle(element).textAlign), "right");
    assert.equal(
      await copy.evaluate((element) => getComputedStyle(element).justifyContent),
      "flex-end",
    );
    const fixedCopy = await publicPage.locator("main h1").textContent();
    await publicPage.locator(".hero-next").click({ force: true });
    assert.equal(await publicPage.locator("main h1").textContent(), fixedCopy);
    await publicPage.emulateMedia({ reducedMotion: "reduce" });
    {
      const evidence = process.env.CLASSIC_SETTINGS_EVIDENCE
        ? resolve(process.env.CLASSIC_SETTINGS_EVIDENCE)
        : null;
      if (evidence) {
        await mkdir(evidence, { recursive: true });
        await page.screenshot({
          path: join(evidence, "admin-classic-enabled.png"),
          fullPage: true,
        });
      }
      const geometry = [];
      for (const width of [1440, 390, 320]) {
        await publicPage.setViewportSize({
          width,
          height: width === 1440 ? 900 : width === 390 ? 844 : 700,
        });
        for (const alignV of ["top", "center", "bottom"])
          for (const alignH of ["left", "center", "right"]) {
            const current = await app.request("/homepage/blocks/" + blockId);
            await app.request("/homepage/blocks/" + blockId, "PUT", {
              revision: current.revision,
              enabled: true,
              position: 0,
              settings: { ...classicSettings, autoplay: false, effect: "fade", alignH, alignV },
            });
            await publicPage.goto(app.baseUrl + "/");
            await publicPage.locator("main h1").filter({ hasText: "Little things," }).waitFor();
            await publicPage
              .locator("[data-hero-image] img")
              .first()
              .evaluate((image) => image.decode());
            await publicPage.evaluate(() => document.fonts.ready);
            const position = await copy.evaluate((element) => ({
              align: getComputedStyle(element).textAlign,
              justify: getComputedStyle(element).justifyContent,
              overflow: document.documentElement.scrollWidth > window.innerWidth,
            }));
            assert.equal(position.overflow, false, `${width}/${alignH}/${alignV}: no overflow`);
            assert.equal(
              position.justify,
              { top: "flex-start", center: "center", bottom: "flex-end" }[alignV],
            );
            if (alignH !== "left") assert.equal(position.align, alignH);
            geometry.push({ width, alignH, alignV, ...position });
            if (evidence && width !== 320)
              await publicPage
                .locator("main section")
                .first()
                .screenshot({
                  path: join(evidence, `classic-${width}-${alignH}-${alignV}.png`),
                });
          }
      }
      if (evidence)
        await writeFile(
          join(evidence, "alignment-geometry.json"),
          JSON.stringify(geometry, null, 2),
        );
    }
    await page.reload();
    await classic.waitFor();
    await page.screenshot({ path: join(out, "admin-classic-layout.png"), fullPage: true });
    await page
      .getByRole("region", { name: "Chia đôi", exact: true })
      .getByRole("button", { name: "Áp dụng", exact: true })
      .click();
    await page.getByRole("status").filter({ hasText: "Đã lưu bố cục" }).waitFor();
    await page.getByLabel("Hiện dấu chấm", { exact: false }).uncheck();
    await page.getByLabel("Hiện mũi tên", { exact: false }).uncheck();
    await page.getByLabel("Căn ngang").selectOption("center");
    const savedSettings = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/homepage/blocks/" + blockId),
    );
    await page.getByRole("button", { name: "Lưu giao diện", exact: true }).click();
    assert.equal((await savedSettings).status(), 200);
    await page.getByRole("status").filter({ hasText: "Đã lưu bố cục" }).waitFor();
    const stored = await app.request("/homepage/blocks/" + blockId);
    assert.equal(stored.settings.layout, "split");
    assert.equal(stored.settings.dots, false);
    assert.equal(stored.settings.arrows, false);
    assert.equal(stored.settings.alignH, "center");
    await publicPage.goto(app.baseUrl + "/");
    await publicPage.locator('[data-hero-layout="split"]').waitFor();
    assert.equal(
      await publicPage
        .locator('[data-hero-slot="copy"]')
        .evaluate((element) => element.classList.contains("text-center")),
      true,
    );
    assert.equal(await publicPage.locator("[data-hero-block-id] button[aria-current]").count(), 0);
    assert.equal(await publicPage.locator("[data-hero-block-id] .hero-arrow").count(), 0);
    for (const slide of original.blocks[0].slides) {
      await page.goto(app.baseUrl + "/admin/homepage/hero/" + slide.id + "/edit");
      await page.getByRole("switch", { name: "Đang hoạt động", exact: true }).uncheck();
      await page.getByRole("button", { name: "Lưu trang chiếu", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "Đã lưu trang chiếu" }).waitFor();
    }
    assert.deepEqual((await app.request("/public/homepage")).blocks, []);
    await publicPage.reload();
    await publicPage.locator("main h1 em").filter({ hasText: "made to touch" }).waitFor();
    assert.equal(await publicPage.locator('[data-hero-layout="split"]').count(), 0);
    assert.equal(await publicPage.locator("[data-hero-block-id]").count(), 0);
    assert.equal(
      await publicPage
        .getByRole("group", { name: "Chọn ảnh", exact: true })
        .getByRole("button")
        .count(),
      5,
    );
    assert.equal((await app.request("/homepage/blocks/" + blockId)).settings.layout, "split");
    console.log(
      "CLASSIC_ADMIN_PROPAGATION_OK seeded=5 Classic→Split dots=false alignH=center; existing no-cache homepage fetch; all five disabled in admin→legacy fallback; canonical block retained",
    );
  },
);

test(
  "shared Halo controls across all six layouts: image overlays, pause, focus, touch, swipe and VI screenshots",
  { timeout: 240000 },
  async (t) => {
    const artifactDir = await artifact();
    const app = await startHeroArtifact({
      artifactDir,
      scenario: "hero",
      seedInput: join(artifactDir, "backend/content-seed.json"),
    });
    t.after(() => app.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const out = resolve(process.env.HERO_CONTROLS_EVIDENCE ?? "../hero-redesign-evidence/halo-v2");
    await mkdir(out, { recursive: true });
    const examples = [
      {
        title: "Gửi chút yêu thương\n*qua từng tấm thiệp*",
        subtitle: "THIỆP GIẤY & QUÀ TẶNG THỦ CÔNG",
        description:
          "Một lời nhắn viết tay, một món quà nhỏ — để những khoảnh khắc bình dị trở nên đáng nhớ.",
        imageDesktop: "/catalogue/greeting-cards-main.jpg",
        alt: "Thiệp giấy thủ công với những lời nhắn yêu thương",
      },
      {
        title: "Góc nhỏ sáng tạo",
        subtitle: "GIẤY ĐẸP CHO Ý TƯỞNG MỚI",
        description: "Những thiết kế mộc mạc dành cho góc làm việc và những ý tưởng mới.",
        imageDesktop: "/catalogue/motivation-notebooks-main.jpeg",
        alt: "Sổ tay đầy cảm hứng",
      },
      {
        title: "Mang thiên nhiên về nhà",
        subtitle: "CẢM HỨNG TỪ NHỮNG ĐIỀU GIẢN DỊ",
        description: "Sắc giấy ấm và những chi tiết được chăm chút dành cho người bạn yêu quý.",
        imageDesktop: "/catalogue/pressed-flower-cards-main.jpg",
        alt: "Thiệp hoa ép thủ công",
      },
      {
        title: "Khám phá Việt Nam",
        subtitle: "KÝ ỨC TRÊN TỪNG TRANG GIẤY",
        description: "Mang theo những chuyến đi và những câu chuyện bạn yêu thích.",
        imageDesktop: "/catalogue/collection-explore-vietnam.webp",
        alt: "Bộ sưu tập khám phá Việt Nam",
      },
      {
        title: "Một lời nhắn chân thành",
        subtitle: "DÀNH TẶNG NGƯỜI THƯƠNG",
        description: "Những tấm thiệp nhỏ lưu giữ lời chúc và tình cảm của bạn.",
        imageDesktop: "/catalogue/greeting-cards-main.jpg",
        alt: "Những tấm thiệp đầy yêu thương",
      },
    ];
    for (const example of examples)
      await app.request("/hero-slides", "POST", {
        blockId,
        active: true,
        primaryText: "Khám phá bộ sưu tập",
        primaryUrl: "/collections",
        secondaryText: "Xem sản phẩm",
        secondaryUrl: "/products",
        ...example,
      });
    const records = [];
    for (const layout of ["classic", "split", "fullwidth", "center", "showcase", "editorial"]) {
      const block = await app.request(`/homepage/blocks/${blockId}`);
      await app.request(`/homepage/blocks/${blockId}`, "PUT", {
        revision: block.revision,
        enabled: true,
        position: 0,
        settings: { ...heroDefaults, layout, delayMs: layout === "classic" ? 5500 : 5000 },
      });
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
        [320, 700],
      ]) {
        const context = await browser.newContext({
          viewport: { width, height },
          locale: "vi-VN",
          hasTouch: width <= 390,
        });
        const page = await context.newPage();
        await page.goto(app.baseUrl + "/");
        const image = page.locator("[data-hero-image]").first();
        await image.waitFor();
        await page.locator(".hero-pause").evaluate((el) => el.click());
        await page.evaluate(() => document.fonts.ready);
        await image
          .locator("img")
          .first()
          .evaluate((img) => img.decode());
        await image.evaluate((el) => {
          const r = el.getBoundingClientRect();
          if (r.bottom > innerHeight - 100 || r.top < 80)
            scrollTo(
              0,
              scrollY +
                r.top -
                Math.min(
                  Math.max(90, (innerHeight - r.height - 100) / 2),
                  innerHeight - 100 - r.height,
                ),
            );
        });
        if (width === 1440) await image.hover();
        await page.waitForFunction(
          () => getComputedStyle(document.querySelector(".hero-arrow")).opacity === "1",
        );
        const halo = await image.locator(".hero-dots").evaluate((el) => {
          const current = el.querySelector('[aria-current="true"] span');
          const idle = el.querySelector('button:not([aria-current="true"]) span');
          const css = getComputedStyle(el),
            active = getComputedStyle(current);
          return {
            background: css.backgroundColor,
            blur: css.backdropFilter,
            active: active.width,
            idle: getComputedStyle(idle).width,
            halo: getComputedStyle(current, "::after").borderTopWidth,
            arrow: getComputedStyle(el.parentElement.querySelector(".hero-arrow svg")).width,
          };
        });
        assert.equal(halo.background, "rgba(0, 0, 0, 0)");
        assert.equal(halo.blur, "none");
        assert.equal(halo.active, width <= 680 ? "14px" : "13px");
        assert.equal(halo.idle, width <= 680 ? "11px" : "10px");
        assert.equal(halo.halo, "1px");
        assert.equal(halo.arrow, width <= 680 ? "30px" : "32px");
        const dots = image.locator(".hero-dot");
        await dots.first().focus();
        await page.keyboard.press("ArrowLeft");
        assert.equal(await dots.last().getAttribute("aria-current"), "true");
        await page.keyboard.press("ArrowRight");
        assert.equal(await dots.first().getAttribute("aria-current"), "true");
        await page.locator(".hero-previous").click();
        assert.equal(await dots.last().getAttribute("aria-current"), "true");
        await page.locator(".hero-previous").focus();
        await page.keyboard.press("ArrowRight");
        assert.equal(
          await dots.last().getAttribute("aria-current"),
          "true",
          "arrows outside dot group ignore keys",
        );
        await page.locator(".hero-next").click();
        assert.equal(await dots.first().getAttribute("aria-current"), "true");
        await page.locator(".hero-next").evaluate((el) => el.blur());
        const dimensions = await image.evaluate((el) => {
          const frame = el.getBoundingClientRect();
          return {
            scrollY,
            viewport: innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            frame: frame.toJSON(),
            dotGap: frame.bottom - el.querySelector(".hero-dots").getBoundingClientRect().bottom,
            arrowDeltas: [...el.querySelectorAll(".hero-arrow")].map((node) => {
              const r = node.getBoundingClientRect();
              return r.y + r.height / 2 - frame.y - frame.height / 2;
            }),
            controls: [...el.querySelectorAll(".hero-arrow, .hero-dot")].map((node) => ({
              className: node.className,
              rect: node.getBoundingClientRect().toJSON(),
              unobscured: node.contains(
                document.elementFromPoint(
                  node.getBoundingClientRect().x + node.getBoundingClientRect().width / 2,
                  node.getBoundingClientRect().y + node.getBoundingClientRect().height / 2,
                ),
              ),
            })),
            copy: [
              ...(el
                .closest("[data-hero-layout]")
                ?.querySelectorAll(
                  '[data-hero-slot="copy"] h1, [data-hero-slot="copy"] p, [data-hero-slot="copy"] a',
                ) ?? []),
            ].map((node) => node.getBoundingClientRect().toJSON()),
          };
        });
        assert(dimensions.scrollWidth <= width, `${layout}/${width}: no overflow`);
        assert(
          Math.abs(dimensions.dotGap - (width <= 680 ? 14 : 28)) <= 1,
          `${layout}/${width}: dots-to-visible-image-bottom gap ${dimensions.dotGap}`,
        );
        assert(
          dimensions.arrowDeltas.every((delta) => Math.abs(delta) <= 2),
          `${layout}/${width}: arrow centres match visible image ${dimensions.arrowDeltas}`,
        );
        for (const { rect, unobscured } of dimensions.controls) {
          assert(rect.width >= 43.99 && rect.height >= 43.99, `${layout}/${width}: hit target`);
          assert(
            unobscured,
            `${layout}/${width}: control unobscured by contact dock or copy ${JSON.stringify({ rect, frame: dimensions.frame })}`,
          );
          assert(
            rect.x >= dimensions.frame.x - 1 && rect.right <= dimensions.frame.right + 1,
            `${layout}/${width}: image-contained controls`,
          );
          for (const copy of dimensions.copy)
            assert(
              rect.right <= copy.left ||
                rect.left >= copy.right ||
                rect.bottom <= copy.top ||
                rect.top >= copy.bottom,
              `${layout}/${width}: no control overlaps copy or CTA`,
            );
        }
        await page.screenshot({
          path: join(out, `${layout}-${width}.png`),
          animations: "disabled",
        });
        if (layout === "split" && width === 1440) {
          await page.mouse.move(0, 0);
          await page.waitForFunction(
            () => getComputedStyle(document.querySelector(".hero-arrow")).opacity === "1",
          );
          await page.screenshot({
            path: join(out, "split-1440-non-hover.png"),
            animations: "disabled",
          });
          await page.locator(".hero-dot").last().focus();
          await page.keyboard.press("Tab");
          assert.equal(
            await page.locator(".hero-pause").evaluate((el) => el.matches(":focus-visible")),
            true,
          );
          const box = await page.locator(".hero-pause").boundingBox();
          assert(box.height >= 44 && box.width > 44, "keyboard pause is visibly revealed");
          await page.screenshot({
            path: join(out, "split-1440-keyboard-pause.png"),
            animations: "disabled",
          });
        }
        records.push({ layout, width, height, ...dimensions });
        if (width <= 390) {
          const dock = page.locator(".floating-contact");
          const dockBefore = await dock.boundingBox();
          await page.evaluate(() => scrollTo(0, 0));
          const initialHits = await image.locator(".hero-arrow, .hero-dot").evaluateAll((nodes) =>
            nodes.map((node) => {
              const r = node.getBoundingClientRect();
              const left = Math.max(0, r.left),
                right = Math.min(innerWidth, r.right);
              const top = Math.max(0, r.top),
                bottom = Math.min(innerHeight, r.bottom);
              return (
                right <= left ||
                bottom <= top ||
                node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
              );
            }),
          );
          assert(
            initialHits.every(Boolean),
            `${layout}/${width}: initial-load visible controls are tappable`,
          );
          const dockTappable = () =>
            dock.locator("a").evaluateAll((nodes) =>
              nodes.every((node) => {
                const r = node.getBoundingClientRect();
                return node.contains(
                  document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
                );
              }),
            );
          assert(await dockTappable(), `${layout}/${width}: initial dock is tappable`);
          await page.locator("main").evaluate((el) => {
            el.style.paddingTop = "600px";
          });
          await image.evaluate((el) => {
            const dockTop = document.querySelector(".floating-contact").getBoundingClientRect().top;
            scrollTo(0, scrollY + el.getBoundingClientRect().bottom - dockTop + 1);
          });
          assert.deepEqual(
            await dock.boundingBox(),
            dockBefore,
            `${layout}/${width}: dock never moves`,
          );
          assert(await dockTappable(), `${layout}/${width}: scrolled dock is tappable`);
          const boundaryDots = await image.locator(".hero-dot").evaluateAll((nodes) =>
            nodes.map((el) => {
              const rect = el.getBoundingClientRect();
              return el.contains(
                document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
              );
            }),
          );
          assert(
            boundaryDots.every(Boolean),
            `${layout}: every dot clears the bottom contact dock`,
          );
          for (let i = 0; i < boundaryDots.length; i++) {
            await image.locator(".hero-dot").nth(i).tap();
            assert.equal(
              await image.locator(".hero-dot").nth(i).getAttribute("aria-current"),
              "true",
            );
          }
          await image.locator(".hero-dot").first().tap();
          await page.locator("main").evaluate((el) => {
            el.style.paddingTop = "";
          });
          const cta = page.getByRole("link", { name: "Khám phá bộ sưu tập", exact: true }).first();
          await cta.evaluate((el) =>
            el.addEventListener(
              "click",
              (event) => {
                event.preventDefault();
                el.setAttribute("data-tap-verified", "true");
              },
              { once: true },
            ),
          );
          await cta.tap();
          assert.equal(
            await cta.getAttribute("data-tap-verified"),
            "true",
            `${layout}: touch CTA remains tappable`,
          );
        }
        await context.close();
      }
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "no-preference",
      });
      await page.clock.install();
      await page.goto(app.baseUrl + "/");
      const image = page.locator("[data-hero-image]").first();
      await image.waitFor();
      const selected = () =>
        page
          .locator(".hero-dot[aria-current=true]")
          .evaluate((el) => [...el.parentNode.children].indexOf(el));
      const initial = await selected();
      const delay = layout === "classic" ? 5500 : 5000;
      await image.hover();
      await page.clock.fastForward(delay * 2);
      assert.equal(await selected(), initial, `${layout}: hover pauses`);
      await page.mouse.move(0, 0);
      await page.clock.fastForward(delay);
      assert.equal(
        await selected(),
        (initial + 1) % examples.length,
        `${layout}: hover exit resumes`,
      );
      await page.locator(".hero-dot").last().focus();
      const focused = await selected();
      await page.clock.fastForward(delay * 2);
      assert.equal(await selected(), focused, `${layout}: focus pauses`);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Space");
      await page.locator(".hero-pause").evaluate((el) => el.blur());
      await page.clock.fastForward(delay * 2);
      assert.equal(await selected(), focused, `${layout}: persistent pause`);
      await page.locator(".hero-pause").evaluate((el) => el.click());
      await page.clock.fastForward(delay);
      const resumed = (focused + 1) % examples.length;
      assert.equal(await selected(), resumed, `${layout}: persistent resume`);
      const touch = (type, x, y) =>
        image.evaluate(
          (el, { type, x, y }) => {
            const point = new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
            return el.dispatchEvent(
              new TouchEvent(type, {
                bubbles: true,
                cancelable: true,
                touches: type === "touchstart" ? [point] : [],
                changedTouches: [point],
              }),
            );
          },
          { type, x, y },
        );
      await touch("touchstart", 180, 100);
      await page.clock.fastForward(delay * 2);
      assert.equal(await selected(), resumed, `${layout}: touch hold pauses`);
      assert.equal(await touch("touchend", 100, 105), true);
      assert.equal(await selected(), (resumed + 1) % examples.length, `${layout}: swipe left`);
      await touch("touchstart", 100, 100);
      await touch("touchend", 180, 105);
      assert.equal(await selected(), resumed, `${layout}: swipe right`);
      await touch("touchstart", 100, 100);
      assert.equal(await touch("touchend", 110, 200), true, "vertical scrolling is not cancelled");
      assert.equal(await selected(), resumed);
      await page.clock.fastForward(delay);
      assert.equal(await selected(), (resumed + 1) % examples.length, `${layout}: release resumes`);
      await page.close();
    }
    await writeFile(join(out, "capture-metadata.json"), JSON.stringify(records, null, 2) + "\n");
    console.log(
      "HERO_HALO_CONTROLS_OK six layouts; image-contained 44px targets; always-visible arrows; 1440/390/320 control hit tests; hover/focus/persistent/hold/swipe pause behavior; 18 VI captures + non-hover + keyboard pause",
    );
  },
);
