import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer as createViteServer } from "vite";
import { chromium } from "playwright";
import { createProfileAuthFixture as createAuthFixture } from "./helpers/profile-fixture.mjs";
import { createRuntime } from "../../backend/dist/runtime.js";
import { startServer } from "../../backend/dist/server.js";

test(
  "admin usability: real auth, slip editing, TinyMCE guard, tooltips and accessible badges",
  { timeout: 240000 },
  async () => {
    const cleanup = [],
      f = await createAuthFixture({ after: (fn) => cleanup.push(fn) });
    console.log("usability: isolated auth fixture ready");
    f.clock.set(new Date());
    let runtime, backend, frontend, browser;
    const username = "ui_" + randomBytes(8).toString("hex"),
      password = randomBytes(24).toString("hex");
    try {
      await f.pool.query("CREATE USER ?@'%' IDENTIFIED BY ?", [username, password]);
      await f.pool.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON \`${f.dbConfig.database}\`.* TO ?@'%'`,
        [username],
      );
      runtime = createRuntime(
        {
          ...f.profileEnv,
          DB_HOST: f.dbConfig.host,
          DB_PORT: String(f.dbConfig.port),
          DB_NAME: f.dbConfig.database,
          DB_USER: username,
          DB_PASSWORD: password,
          AUTH_JWT_SECRET: f.config.jwtSecret,
          AUTH_ALLOWED_ORIGINS: "http://127.0.0.1:1",
          ANALYTICS_ID_SECRET: randomBytes(32).toString("hex"),
        },
        f.clock,
      );
      backend = await startServer({
        host: "127.0.0.1",
        port: 0,
        release: { releaseId: "e2e-usability", sourceSha: "test" },
        appOptions: runtime.appOptions,
      });
      console.log("usability: backend ready");
      const previous = process.env.BACKEND_PORT;
      process.env.BACKEND_PORT = String(backend.address().port);
      try {
        frontend = await createViteServer({
          configFile: resolve("vite.local.config.ts"),
          cacheDir: resolve(".superpowers/e2e/usability-vite"),
          server: { host: "127.0.0.1", port: 0 },
          logLevel: "error",
        });
      } finally {
        if (previous === undefined) delete process.env.BACKEND_PORT;
        else process.env.BACKEND_PORT = previous;
      }
      await frontend.listen();
      await frontend.warmupRequest("/src/main.tsx");
      await frontend.warmupRequest("/src/features/admin/shell/admin-entry.tsx");
      console.log("usability: frontend ready");
      const base = "http://127.0.0.1:" + frontend.httpServer.address().port;
      runtime.appOptions.config.allowedOrigins.splice(0, 1, base);
      browser = await chromium.launch();
      console.log("usability: browser ready");
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.setDefaultTimeout(15000);
      // Functional acceptance must not depend on the availability of Google Fonts.
      // Keep the real local styles/editor; the browser uses the CSS font fallback.
      await page.route(/^https:\/\/fonts\.googleapis\.com\//, (route) =>
        route.fulfill({
          contentType: "text/css",
          body: "/* Browser CSS font fallback for offline acceptance. */",
        }),
      );
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const directory = resolve(".superpowers/e2e/admin-usability");
      await mkdir(directory, { recursive: true });
      const shot = async (name) => {
        await page.waitForFunction(() =>
          document
            .getAnimations()
            .every(
              (a) =>
                a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity,
            ),
        );
        await page.screenshot({ path: resolve(directory, name + ".png"), fullPage: false });
      };
      const unloadBlocked = () =>
        page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      const heading = (name) => page.getByRole("heading", { name, exact: true });
      const go = async (path) => {
        console.log("usability: opening " + path);
        await page.goto(base + path, { waitUntil: "domcontentloaded" });
      };
      const noOverflow = async () =>
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          true,
        );
      await go("/admin");
      await page.getByLabel("Tên tài khoản", { exact: true }).fill("admin");
      await page.getByLabel("Mật khẩu", { exact: true }).fill(f.secrets.masterPassword);
      await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
      await heading("Bảng điều khiển").waitFor();
      console.log("usability: login verified");

      // CSS automatically renders an icon-only rail on tablet even without a manual collapse.
      await page.setViewportSize({ width: 900, height: 1000 });
      const tabletLink = page
        .locator("#admin-sidebar")
        .getByRole("link", { name: "Bảng điều khiển", exact: true });
      await tabletLink.and(page.locator("[data-state]")).waitFor();
      await tabletLink.focus();
      await page.getByRole("tooltip", { name: "Bảng điều khiển", exact: true }).waitFor();
      await shot("sidebar-tablet-focus");
      await page.keyboard.press("Escape");
      await page.getByRole("tooltip").waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await tabletLink.and(page.locator(":not([data-state])")).waitFor();
      await page.mouse.move(900, 100);
      await tabletLink.focus();
      assert.equal(await page.getByRole("tooltip").count(), 0);

      // A fresh browser context isolates all IndexedDB catalogue/business data from user browsers.
      await go("/admin/sales/slips/PMH-2026-0002/edit?returnTo=%2Fadmin%2Fsales%2Fslips%3F");
      await heading("Chỉnh sửa phiếu mua hàng").waitFor();
      await page.getByRole("button", { name: "Hủy", exact: true }).click();
      await heading("Phiếu mua hàng").waitFor();
      await page.getByRole("link", { name: "PMH-2026-0002", exact: true }).click();
      await heading("PMH-2026-0002").waitFor();
      await page.getByRole("link", { name: "Chỉnh sửa", exact: true }).click();
      await heading("Chỉnh sửa phiếu mua hàng").waitFor();
      await shot("slip-edit-desktop");

      for (const [path, title, kind] of [
        ["/admin/products/create", "Thêm sản phẩm", "product"],
        ["/admin/content/posts/create", "Thêm bài viết", "post"],
      ]) {
        await go(path);
        await heading(title).waitFor();
        const body =
          kind === "post"
            ? page.frameLocator('iframe[title="Nội dung bài viết"]').locator("body")
            : page.getByLabel("Mô tả (Tiếng Việt)");
        await body.waitFor();
        assert.equal(await unloadBlocked(), false);
        await page.getByRole("button", { name: "Đổi giao diện sáng tối" }).click();
        await body.waitFor();
        await page.getByRole("button", { name: "Quay lại", exact: true }).click();
        await page.waitForURL((url) => !url.pathname.endsWith("/create"));
        assert.equal(await page.getByRole("dialog").count(), 0);
        await go(path);
        await body.waitFor();
        await body.click();
        await body.pressSequentially("Nội dung kiểm chứng chưa lưu", { delay: 15 });
        assert.equal(await unloadBlocked(), true);
        await shot(title === "Thêm bài viết" ? "post-editor-desktop" : "product-editor-desktop");
        await page.getByRole("button", { name: "Quay lại", exact: true }).click();
        await page.getByRole("dialog", { name: "Bỏ thay đổi chưa lưu?" }).waitFor();
        await page.keyboard.press("Escape");
        await body.fill("");
        await page.waitForFunction(() =>
          window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
        );
        assert.equal(await unloadBlocked(), false);
        await page.getByRole("button", { name: "Quay lại", exact: true }).click();
        await page.waitForURL((url) => !url.pathname.endsWith("/create"));
        assert.equal(await page.getByRole("dialog").count(), 0);
      }

      await go("/admin/products/create");
      await heading("Thêm sản phẩm").waitFor();
      await page.getByLabel(/^Tên sản phẩm\s*\*?$/).fill("Kiểm chứng SEO tiếng Anh");
      await page.getByLabel(/^Mã sản phẩm\s*\*?$/).fill("940004");
      await page.getByLabel("Mô tả (Tiếng Việt)", { exact: true }).fill("Mô tả giữ nguyên.");
      await page
        .getByRole("combobox", { name: /^Loại sản phẩm\s*\*?$/ })
        .selectOption({ index: 1 });
      await page.getByRole("combobox", { name: /^Bộ sưu tập\s*\*?$/ }).selectOption({ index: 1 });
      const openSeo = () =>
        page
          .locator("summary")
          .filter({ hasText: /^Thiết lập SEO$/ })
          .click();
      const enTitle = () => page.getByLabel(/^Tiêu đề SEO \(English\)/);
      const enDescription = () => page.getByLabel(/^Mô tả SEO \(English\)/);
      const productResponse = (method) =>
        page.waitForResponse(
          (response) =>
            response.url().includes("/api/products") && response.request().method() === method,
        );
      await openSeo();
      assert.equal(await enTitle().inputValue(), "");
      assert.equal(await enDescription().inputValue(), "");
      await enTitle().fill("Initial English title");
      await enDescription().fill("Initial English description");
      const createdResponse = productResponse("POST");
      await page.getByRole("button", { name: "Tạo sản phẩm", exact: true }).click();
      const createdHttp = await createdResponse;
      assert.equal(createdHttp.status(), 201);
      const createdProduct = await createdHttp.json();
      await page.waitForURL((url) => url.pathname === "/admin/products/list");
      const editProduct = async () => {
        await go(`/admin/products/${createdProduct.id}/edit`);
        await heading("Chỉnh sửa sản phẩm").waitFor();
        await openSeo();
      };
      await editProduct();
      assert.equal(await enTitle().inputValue(), "Initial English title");
      assert.equal(await enDescription().inputValue(), "Initial English description");
      assert.equal(await unloadBlocked(), false);
      for (const [field, length] of [
        [enTitle, 101],
        [enDescription, 321],
      ]) {
        await field().fill("X".repeat(length));
        const rejected = productResponse("PUT");
        await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
        assert.equal((await rejected).status(), 400);
        await page.locator(".a-field").filter({ has: field() }).getByRole("alert").waitFor();
        assert.equal(await field().inputValue(), "X".repeat(length));
        assert.equal(await unloadBlocked(), true);
        await field().fill(
          field === enTitle ? "Initial English title" : "Initial English description",
        );
      }
      await enTitle().fill("T".repeat(100));
      await enDescription().fill("D".repeat(320));
      const updatedResponse = productResponse("PUT");
      await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
      const updatedHttp = await updatedResponse;
      assert.equal(updatedHttp.status(), 200);
      assert.deepEqual(updatedHttp.request().postDataJSON(), {
        seoTitleEn: "T".repeat(100),
        seoDescriptionEn: "D".repeat(320),
        revision: createdProduct.revision,
      });
      const updatedProduct = await updatedHttp.json();
      assert.equal(updatedProduct.revision, createdProduct.revision + 1);
      assert.equal(updatedProduct.seoTitle, createdProduct.seoTitle);
      assert.equal(updatedProduct.seoDescription, createdProduct.seoDescription);
      await page.waitForURL((url) => url.pathname === "/admin/products/list");
      await editProduct();
      assert.equal(await enTitle().inputValue(), "T".repeat(100));
      assert.equal(await enDescription().inputValue(), "D".repeat(320));
      await enTitle().fill("");
      const clearedResponse = productResponse("PUT");
      await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
      const clearedHttp = await clearedResponse;
      assert.equal(clearedHttp.status(), 200);
      assert.deepEqual(clearedHttp.request().postDataJSON(), {
        seoTitleEn: "",
        revision: updatedProduct.revision,
      });
      const clearedProduct = await clearedHttp.json();
      assert.equal(clearedProduct.revision, updatedProduct.revision + 1);
      assert.equal(clearedProduct.seoTitleEn, "");
      assert.equal(clearedProduct.seoDescriptionEn, "D".repeat(320));
      await page.waitForURL((url) => url.pathname === "/admin/products/list");
      await editProduct();
      assert.equal(await enTitle().inputValue(), "");
      assert.equal(await enDescription().inputValue(), "D".repeat(320));
      assert.equal(await unloadBlocked(), false);
      console.log(
        "TASK_4_PRODUCT_SEO_ROUNDTRIP_OK create/edit/reload/clear; 100/320 limits; unchanged VI excluded from PUT; revisions/dirty state",
      );

      // Edit a real nonempty seeded article, including the date-only seed representation.
      await go("/admin/content/posts");
      await page.locator('a[href^="/admin/content/posts/journal-"]').first().click();
      await page.getByRole("link", { name: "Chỉnh sửa", exact: true }).click();
      const existingBody = page.frameLocator('iframe[title="Nội dung bài viết"]').locator("body");
      await existingBody.waitFor();
      const textBefore = await existingBody.innerText();
      assert.ok(textBefore.length > 100);
      await existingBody.click();
      await existingBody.press("Control+End");
      await existingBody.pressSequentially(" Kiểm chứng hoàn nguyên", { delay: 15 });
      assert.equal(await unloadBlocked(), true);
      await page.getByRole("button", { name: "Hoàn tác", exact: true }).click();
      assert.equal(await existingBody.innerText(), textBefore);
      await page.waitForFunction(() =>
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      );
      const publishAt = page.getByLabel("Ngày xuất bản", { exact: true });
      const originalDate = await publishAt.inputValue();
      await publishAt.fill(originalDate === "2026-08-26" ? "2026-08-27" : "2026-08-26");
      await page.waitForFunction(
        () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      );
      await publishAt.fill(originalDate);
      await page.waitForFunction(() =>
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      );
      await page.getByRole("button", { name: "Quay lại", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/admin/content/posts");
      assert.equal(await page.getByRole("dialog").count(), 0);

      await go("/admin/settings/profile");
      // The sign-in name is the one field of a user's own profile that never changes.
      const readOnly = page.getByLabel("Tên tài khoản", { exact: true });
      await readOnly.waitFor();
      await readOnly.focus();
      const initial = await readOnly.inputValue();
      await page.keyboard.type("Không được sửa");
      assert.equal(await readOnly.inputValue(), initial);
      assert.equal(
        await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).count(),
        0,
      );
      await shot("protected-profile-desktop");

      await page.getByRole("button", { name: "Thu gọn thanh bên" }).click();
      const link = page
        .locator("#admin-sidebar")
        .getByRole("link", { name: "Bảng điều khiển", exact: true });
      await link.hover();
      const tip = page.getByRole("tooltip", { name: "Bảng điều khiển", exact: true });
      await tip.waitFor();
      const b = await tip.boundingBox(),
        l = await link.boundingBox();
      assert.ok(
        b.x >= l.x + l.width && b.x + b.width <= 1440 && b.y >= 0 && b.y + b.height <= 1000,
      );
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden" });
      await page.mouse.move(900, 100);
      await link.focus();
      await tip.waitFor();
      await shot("sidebar-tooltip-desktop");
      await page.keyboard.press("Escape");
      const last = page.locator("#admin-sidebar .a-nav-link").last();
      await last.scrollIntoViewIfNeeded();
      await last.hover();
      await page.getByRole("tooltip").waitFor();
      const lastBounds = await page.getByRole("tooltip").boundingBox();
      assert.ok(lastBounds.y >= 0 && lastBounds.y + lastBounds.height <= 1000);
      await page.keyboard.press("Escape");

      await go("/admin/components/data-display");
      await page.locator(".a-badge-privilege").first().waitFor();
      await page.locator(".a-badge-privilege").first().scrollIntoViewIfNeeded();
      for (const theme of ["light", "dark"]) {
        const dark = await page
          .locator(".admin-root")
          .evaluate((el) => el.classList.contains("dark"));
        if (dark !== (theme === "dark"))
          await page.getByRole("button", { name: "Đổi giao diện sáng tối" }).click();
        const ratios = await page.locator(".a-badge").evaluateAll((nodes) => {
          const luminance = (color) => {
            const rgb = color
              .match(/[\d.]+/g)
              .slice(0, 3)
              .map(Number)
              .map((n) => {
                const v = n / 255;
                return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
              });
            return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
          };
          return nodes.map((el) => {
            const s = getComputedStyle(el),
              a = luminance(s.color),
              b = luminance(s.backgroundColor);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          });
        });
        assert.ok(
          ratios.length >= 6 && ratios.every((ratio) => ratio >= 4.5),
          JSON.stringify(ratios),
        );
        await shot("badges-" + theme + "-desktop");
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow();
      await page.locator(".a-badge-privilege").first().scrollIntoViewIfNeeded();
      await shot("badges-mobile");
      await page.getByRole("button", { name: "Mở menu quản trị" }).click();
      assert.equal(await page.getByRole("tooltip").count(), 0);
      await page
        .getByRole("dialog")
        .getByRole("link", { name: "Danh sách sản phẩm", exact: true })
        .waitFor();
      await shot("navigation-mobile");
      await page.keyboard.press("Escape");
      await go("/admin/sales/slips/PMH-2026-0002/edit");
      await heading("Chỉnh sửa phiếu mua hàng").waitFor();
      await noOverflow();
      await shot("slip-edit-mobile");
      await go("/admin/content/posts/create");
      await page.frameLocator('iframe[title="Nội dung bài viết"]').locator("body").waitFor();
      await noOverflow();
      await shot("post-editor-mobile");
      assert.deepEqual(errors, []);
    } catch (error) {
      console.error(error);
      throw error;
    } finally {
      await browser?.close();
      await frontend?.close();
      await frontend?.watcher.close();
      if (backend)
        await new Promise((done) => {
          backend.closeAllConnections();
          backend.close(done);
        });
      await runtime?.close();
      await f.pool.query("DROP USER IF EXISTS ?@'%'", [username]);
      for (const close of cleanup.reverse()) await close();
    }
  },
);
