import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { loadFontFixture } from "./i18n-visual.mjs";
import { startHeroArtifact } from "../tests/e2e/helpers/hero-artifact.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");

export const FINAL_LAYOUTS = ["split", "fullwidth", "center", "showcase", "editorial"];
export const FINAL_SCREENSHOTS = [
  ...FINAL_LAYOUTS.flatMap((layout) => [1920, 768, 390].map((width) => layout + "-" + width)),
  "legacy",
  "admin-list",
  "admin-editor-vi",
  "admin-editor-en",
  "admin-settings",
  ...[1920, 768, 390].map((width) => "admin-preview-" + width),
];
const metrics = [
  "largest-contentful-paint",
  "first-contentful-paint",
  "cumulative-layout-shift",
  "total-blocking-time",
  "speed-index",
  "performance",
  "accessibility",
  "best-practices",
  "seo",
];
const digest = (value) => assert.match(value ?? "", /^[a-f0-9]{64}$/, "Missing evidence digest");
function performance(value) {
  assert.equal(value?.cells?.length, 2, "Both device metrics required");
  assert.deepEqual(value.cells.map((cell) => cell.device).sort(), ["desktop", "mobile"]);
  for (const cell of value.cells) {
    assert.equal(cell.runs, 3);
    for (const key of metrics) {
      assert(Number.isFinite(cell.medians?.[key]), "Missing finite " + key);
      const range = cell.ranges?.[key];
      assert(
        Array.isArray(range) && range.length === 2 && range.every(Number.isFinite),
        "Missing finite metric range",
      );
      assert(range[0] <= cell.medians[key] && cell.medians[key] <= range[1]);
    }
  }
}
export function assertFinalBundle(bundle) {
  assert(bundle?.baseline, "Missing baseline");
  assert.match(bundle.identity?.sourceSha ?? "", /^[a-f0-9]{40}$/, "Missing producer SHA");
  digest(bundle.identity.configSha256);
  digest(bundle.identity.mediaIdentity);
  if (bundle.fontSupplement || bundle.identity.fontSupplementSha256) {
    digest(bundle.identity.fontSupplementSha256);
    assert.equal(
      bundle.fontSupplement?.sha256,
      bundle.identity.fontSupplementSha256,
      "Frame font identity differs",
    );
  }
  digest(bundle.baseline.receiptSha256);
  assert.match(bundle.baseline.sourceSha ?? "", /^[a-f0-9]{40}$/);
  performance(bundle.baseline.performance);
  assert.equal(bundle.vi?.status, "MATCH", "Final VI gate must MATCH");
  assert.equal(bundle.vi.comparisonStatus, "MATCH", "Complete VI result must MATCH");
  assert.equal(bundle.vi.cases, 31, "Complete VI state set required");
  assert.deepEqual(
    bundle.scenarios?.map((value) => value.scenario).sort(),
    ["legacy", ...FINAL_LAYOUTS].sort(),
    "All six scenarios required",
  );
  for (const entry of bundle.scenarios) {
    assert.deepEqual(entry.identity, bundle.identity, "Scenario source/config/media differs");
    performance(entry.performance);
    const calibration = entry.performance.calibration;
    assert.equal(calibration?.length, 6, "Missing calibration");
    assert.deepEqual(calibration.map((value) => `${value.device}:${value.run}`).sort(), [
      "desktop:1",
      "desktop:2",
      "desktop:3",
      "mobile:1",
      "mobile:2",
      "mobile:3",
    ]);
    assert(
      calibration.every((value) => value.status === "MATCH"),
      "CALIBRATION_DRIFT is not accepted",
    );
  }
  assert.deepEqual(
    bundle.screenshots?.map((value) => value.key).sort(),
    [...FINAL_SCREENSHOTS].sort(),
    "Missing required public/admin screenshots",
  );
  for (const screenshot of bundle.screenshots) {
    assert(screenshot.file?.endsWith(".png"));
    digest(screenshot.sha256);
    assert.deepEqual(screenshot.identity, bundle.identity, "Screenshot producer differs");
  }
  assert.deepEqual(
    bundle.rollback?.map((value) => value.sha).sort(),
    ["bd45a06664f15ce07cabb1e5e39777568e547371", "721a6ec430e803eb6bdb84066440d3840191599e"].sort(),
    "Missing actual old rollback evidence",
  );
  for (const rollback of bundle.rollback) {
    assert.equal(rollback.preserved, true);
    assert.equal(rollback.capability, 8);
    assert.equal(rollback.checksums, 7);
    assert(rollback.sourceFiles > 0);
    digest(rollback.schemaBinarySha256);
    assert(rollback.actions.includes("content-seed"));
    assert(!rollback.actions.includes("content-migrate"));
  }
  assert(
    !compareHomePerformance(bundle.baseline.performance, bundle.scenarios).some((row) =>
      Object.values(row.metrics).some((metric) => metric.worse),
    ),
    "Worse metrics require paired investigation and an explicit owner decision",
  );
}

export async function verifyFinalFiles(bundle) {
  for (const screenshot of bundle.screenshots) {
    const bytes = await readFile(screenshot.file);
    assert.equal(hash(bytes), screenshot.sha256, "Screenshot bytes changed");
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "Screenshot is not PNG");
    const image = PNG.sync.read(bytes);
    assert(image.width > 0 && image.height > 0, "Empty screenshot");
  }
  if (bundle.fontSupplement)
    assert.equal(
      (await loadFontFixture(bundle.fontSupplement.file)).sha256,
      bundle.fontSupplement.sha256,
      "Frame font archive changed",
    );
}

export function compareHomePerformance(baseline, scenarios) {
  performance(baseline);
  return scenarios.flatMap((entry) =>
    entry.performance.cells.map((cell) => {
      const before = baseline.cells.find((value) => value.device === cell.device);
      assert(before);
      return {
        scenario: entry.scenario,
        device: cell.device,
        metrics: Object.fromEntries(
          [...new Set([...metrics, ...Object.keys(before.medians)])].map((key) => {
            const old = before.medians[key],
              current = cell.medians[key];
            assert(Number.isFinite(current));
            return [
              key,
              {
                before: old,
                after: current,
                delta: current - old,
                baselineRange: before.ranges[key],
                range: cell.ranges[key],
                worse:
                  key.includes("paint") ||
                  ["cumulative-layout-shift", "total-blocking-time", "speed-index"].includes(key)
                    ? current > old
                    : current < old,
              },
            ];
          }),
        ),
      };
    }),
  );
}

export async function pauseHeroForEvidence(root) {
  const pause = root.getByRole("button", { name: "Tạm dừng", exact: true });
  await pause.focus();
  await pause.press("Space");
}

export async function captureFinalEvidence({
  receipt,
  outDir,
  baselineRoot,
  legacyPerformance,
  vi,
  homeLighthouse,
}) {
  const identity = {
    sourceSha: receipt.sourceSha,
    configSha256: hash(await readFile(join(receipt.artifactDir, "backend/seo-site.json"))),
    mediaIdentity: receipt.fixture.mediaIdentity,
    ...(receipt.hashes.fontSupplement
      ? { fontSupplementSha256: receipt.hashes.fontSupplement }
      : {}),
  };
  const baselineReceipt = await readFile(join(baselineRoot, "receipt.json"));
  const baselinePerformanceRoot = join(dirname(baselineRoot), "home-performance");
  assert.equal(
    (await json(join(baselinePerformanceRoot, "receipt.json"))).sourceSha,
    JSON.parse(baselineReceipt).sourceSha,
    "Baseline performance producer differs",
  );
  const bundle = {
    identity,
    baseline: {
      sourceSha: JSON.parse(baselineReceipt).sourceSha,
      receiptSha256: hash(baselineReceipt),
      performance: (await json(join(baselinePerformanceRoot, "result.json"))).performance,
    },
    vi,
    scenarios: [{ scenario: "legacy", identity, performance: legacyPerformance }],
    screenshots: [],
    rollback: await Promise.all(
      ["bd45a06", "721a6ec"].map((ref) =>
        json(join(dirname(baselineRoot), `task-13-rollback-${ref}.json`)),
      ),
    ),
  };
  const shots = join(outDir, "screenshots");
  await mkdir(shots);
  const fonts = await loadFontFixture(receipt.fontManifest);
  const browser = await chromium.launch({
    executablePath: receipt.chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  let app;
  const errors = [],
    knownBaselineErrors = [],
    interactions = [],
    writes = [];
  try {
    app = await startHeroArtifact({
      artifactDir: receipt.artifactDir,
      clock: new Date(receipt.clock),
      seedInput: receipt.seedInput,
      scenario: "final",
      dependencyRoot: join(receipt.sourceRoot, "backend/node_modules"),
    });
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1000 },
      locale: "vi-VN",
      timezoneId: "Asia/Ho_Chi_Minh",
    });
    await context.route("**/*", (route) => {
      const resource = fonts.resources.get(route.request().url());
      if (resource)
        return route.fulfill({
          status: 200,
          contentType: resource.contentType,
          body: resource.body,
          headers: { "access-control-allow-origin": "*" },
        });
      if (
        ["fonts.googleapis.com", "fonts.gstatic.com"].includes(
          new URL(route.request().url()).hostname,
        )
      )
        throw new Error("Unpinned font request " + route.request().url());
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => {
      const record = { url: page.url(), message: error.message, stack: error.stack };
      if (
        ["/", "/en/", "/en"].includes(new URL(page.url()).pathname) &&
        error.message ===
          "Transition was aborted because of invalid state. Animation start failed" &&
        !error.stack
      )
        knownBaselineErrors.push(record);
      else errors.push(record);
    });
    page.on("request", (request) => {
      if (
        /\/api\/(hero-slides|homepage\/blocks)/.test(request.url()) &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method())
      )
        writes.push({ url: request.url(), method: request.method() });
    });
    const screenshot = async (key) => {
      await page.evaluate(() => {
        scrollTo(0, 0);
        return document.fonts.ready;
      });
      await page.locator("[data-hero-block-id] [inert]").waitFor({ state: "detached" });
      await page.locator("[data-hero-block-id]").evaluateAll(async (roots) => {
        await Promise.all(
          roots
            .flatMap((root) => root.getAnimations({ subtree: true }))
            .filter((animation) =>
              Number.isFinite(animation.effect?.getComputedTiming().iterations),
            )
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      const file = join(shots, key + ".png");
      await page.screenshot({ path: file, fullPage: true });
      bundle.screenshots.push({ key, file, sha256: hash(await readFile(file)), identity });
      await save(join(outDir, "final-bundle-partial.json"), bundle);
    };
    assert.deepEqual((await app.request("/public/homepage")).blocks, []);
    await page.goto(app.baseUrl + "/");
    await page.locator("h1").waitFor();
    await screenshot("legacy");
    const blockId = "00000000-0000-4000-8000-000000000001",
      blockPath = "/homepage/blocks/" + blockId;
    const require = createRequire(join(receipt.artifactDir, "backend/package.json"));
    const { heroDefaults } = require(
      join(receipt.artifactDir, "backend/dist/homepage/definitions.js"),
    );
    const input = {
      blockId,
      title: "Những trang giấy mới",
      titleEn: "Paper stories, thoughtfully made",
      subtitle: "Góc giấy nhỏ cho ý tưởng lớn",
      subtitleEn: "A little paper space for big ideas",
      description: "Lưu giữ câu chuyện mỗi ngày với những cuốn sổ được chăm chút.",
      descriptionEn: "Notebooks for everyday ideas and thoughtful gifts.",
      primaryText: "Khám phá bộ sưu tập",
      primaryTextEn: "Explore the collection",
      primaryUrl: "/products",
      alt: "Những cuốn sổ giấy được chăm chút",
      altEn: "Thoughtfully made paper notebooks",
      imageDesktop: "/catalogue/about-brand-world.webp",
      imageTablet: "/catalogue/about-product-table.webp",
      imageMobile: "/catalogue/card-hue.webp",
      active: true,
    };
    const row = await app.request("/hero-slides", "POST", input);
    await app.request("/hero-slides", "POST", {
      ...input,
      title: "Cảm hứng mỗi ngày",
      titleEn: "Everyday inspiration",
    });
    bundle.media = await Promise.all(
      [input.imageDesktop, input.imageTablet, input.imageMobile].map(async (path) => ({
        path,
        sha256: hash(await readFile(join(receipt.artifactDir, "frontend", path))),
      })),
    );
    for (const layout of FINAL_LAYOUTS) {
      const block = await app.request(blockPath);
      await app.request(blockPath, "PUT", {
        revision: block.revision,
        position: block.position,
        enabled: true,
        settings: { ...heroDefaults, layout },
      });
      app.clock.advance(60001);
      const publicBlock = (await app.request("/public/homepage")).blocks[0];
      assert.equal(publicBlock.settings.layout, layout);
      assert.equal(publicBlock.slides.length, 2);
      for (const width of [1920, 768, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(app.baseUrl + "/");
        const root = page.locator("[data-hero-block-id]");
        await root.waitFor();
        await root
          .locator("img")
          .first()
          .evaluate((image) => image.decode());
        if (layout === "split" && width === 390) {
          const active = () =>
            root.locator("[data-hero-slide-id]").getAttribute("data-hero-slide-id");
          await root.locator("[data-hero-image]").hover();
          const before = await active();
          await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 5100)));
          assert.equal(await active(), before, "Hover must pause autoplay");
          await page.mouse.move(0, 0);
          await page.waitForFunction(
            (previous) =>
              document.querySelector("[data-hero-slide-id]")?.getAttribute("data-hero-slide-id") !==
              previous,
            before,
            { timeout: 7000 },
          );
          await root.locator("a").first().focus();
          const focused = await active();
          await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 5100)));
          assert.equal(await active(), focused, "Focus must pause autoplay");
          bundle.autoplayInteraction = {
            hoverPause: true,
            focusPause: true,
            normalAutoplayAdvanced: true,
            delayMs: heroDefaults.delayMs,
          };
        }
        await pauseHeroForEvidence(root);
        await root.getByRole("button", { name: "Trang chiếu tiếp theo", exact: true }).click();
        await root.getByRole("button", { name: "Trang chiếu trước", exact: true }).click();
        await root.getByRole("button", { name: "Chọn trang chiếu 1", exact: true }).click();
        await page.getByRole("heading", { name: input.title, exact: true }).waitFor();
        const frame = await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
          source: document.querySelector("[data-hero-block-id] img").currentSrc,
          rect: document.querySelector("[data-hero-block-id] img").getBoundingClientRect().toJSON(),
        }));
        assert(frame.scroll <= frame.width, "Horizontal overflow " + layout + "/" + width);
        assert(frame.rect.width > 0 && frame.rect.height > 0);
        assert(
          frame.source.includes(
            width < 640 ? "card-hue" : width < 1024 ? "about-product-table" : "about-brand-world",
          ),
        );
        await root.locator("a").first().focus();
        await page.keyboard.press("ArrowRight");
        assert(await root.evaluate((element) => element.contains(document.activeElement)));
        await page.keyboard.press("ArrowLeft");
        assert.equal(await root.locator("a").first().getAttribute("href"), "/products");
        await screenshot(layout + "-" + width);
        interactions.push({ layout, width, ...frame, keyboardFocusRetained: true });
      }
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(app.baseUrl + "/");
    assert.equal(await page.locator("[data-hero-motion]").getAttribute("data-hero-motion"), "none");
    assert.equal(await page.getByRole("button", { name: "Tạm dừng", exact: true }).count(), 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const sharp = createRequire(import.meta.url)("sharp");
    const bytes = await sharp(join(receipt.artifactDir, "frontend", input.imageDesktop))
      .resize(1600, 800)
      .webp()
      .toBuffer();
    const image = await app.request("/media", "POST", {
      mimeType: "image/webp",
      data: bytes.toString("base64"),
    });
    const latest = await app.request("/hero-slides/" + row.id);
    await app.request("/hero-slides/" + row.id, "PUT", {
      revision: latest.revision,
      imageDesktop: image.id,
    });
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.goto(app.baseUrl + "/admin/login");
    await page.getByLabel("Tên tài khoản").fill("admin");
    await page.getByLabel("Mật khẩu", { exact: true }).fill(app.secrets.masterPassword);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    await page.waitForURL((url) => !url.pathname.includes("/login"));
    await page.goto(app.baseUrl + "/admin/homepage/hero");
    await page.getByRole("link", { name: input.title, exact: true }).waitFor();
    await screenshot("admin-list");
    await page.getByRole("link", { name: input.title, exact: true }).click();
    await page.getByRole("heading", { name: "Thông tin máy chủ" }).waitFor();
    await page.getByText(/1600 × 800/).waitFor();
    await screenshot("admin-editor-vi");
    await page.getByRole("tab", { name: "English", exact: true }).click();
    await screenshot("admin-editor-en");
    await page.goto(app.baseUrl + "/admin/homepage/hero/layout");
    await page.getByRole("heading", { name: "Bố cục Hero", exact: true }).waitFor();
    await screenshot("admin-settings");
    await page
      .getByRole("region", { name: "Toàn chiều rộng", exact: true })
      .getByRole("button", { name: "Xem trước", exact: true })
      .click();
    for (const [width, label] of [
      [1920, "Máy tính 1920"],
      [768, "Máy tính bảng 768"],
      [390, "Điện thoại 390"],
    ]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page
        .frameLocator("iframe")
        .getByRole("heading", { name: input.title, exact: true })
        .waitFor();
      await page.waitForFunction(() => {
        const frame = document.querySelector("iframe");
        return (
          Math.abs(
            Number(frame.height) -
              Math.ceil(frame.contentDocument.querySelector("main").getBoundingClientRect().height),
          ) <= 1
        );
      });
      await screenshot("admin-preview-" + width);
    }
    assert.deepEqual(errors, [], "New browser errors");
    assert.deepEqual(writes, [], "Preview wrote CMS state");
    bundle.browser = { interactions, errors, knownBaselineErrors, writes, reducedMotion: true };
    bundle.adminMedia = {
      id: image.id,
      sha256: hash(bytes),
      width: 1600,
      height: 800,
      adminFixtureOnly: true,
    };
    if (receipt.fontSupplement)
      bundle.fontSupplement = {
        file: receipt.fontSupplement,
        sha256: (await loadFontFixture(receipt.fontSupplement)).sha256,
      };
    await save(join(outDir, "final-bundle-partial.json"), bundle);
    await browser.close();
    const restore = await app.request("/hero-slides/" + row.id);
    await app.request("/hero-slides/" + row.id, "PUT", {
      revision: restore.revision,
      imageDesktop: input.imageDesktop,
    });
    for (const layout of FINAL_LAYOUTS) {
      const block = await app.request(blockPath);
      await app.request(blockPath, "PUT", {
        revision: block.revision,
        position: block.position,
        enabled: true,
        settings: { ...heroDefaults, layout },
      });
      app.clock.advance(60001);
      const publicBlock = (await app.request("/public/homepage")).blocks[0];
      assert.equal(publicBlock.settings.layout, layout);
      const performance = await homeLighthouse(
        app.baseUrl,
        receipt,
        join(outDir, "lighthouse-" + layout),
        layout,
      );
      bundle.scenarios.push({
        scenario: layout,
        identity,
        performance,
        settings: publicBlock.settings,
      });
      await save(join(outDir, "final-bundle-partial.json"), bundle);
    }
    bundle.performanceComparison = compareHomePerformance(
      bundle.baseline.performance,
      bundle.scenarios,
    );
    await save(join(outDir, "final-bundle.json"), bundle);
    return bundle;
  } finally {
    await app?.close();
    await browser.close();
  }
}
