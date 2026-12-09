import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
export async function assertHeroDesigner({ app, blockId, heroDefaults, out }) {
  if (out) await mkdir(out, { recursive: true });
  const row = await app.request("/hero-slides", "POST", {
    blockId,
    title: "Thiết kế của tôi",
    active: true,
    imageDesktop: "/catalogue/greeting-cards-main.jpg",
    alt: "Thiệp giấy",
    primaryText: "Khám phá",
    primaryUrl: "/products",
  });
  const block = await app.request(`/homepage/blocks/${blockId}`);
  await app.request(`/homepage/blocks/${blockId}`, "PUT", {
    revision: block.revision,
    position: 0,
    enabled: true,
    settings: { ...heroDefaults, layout: "custom", autoplay: false },
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    await page.goto(app.baseUrl + `/admin/homepage/hero/${row.id}/edit`);
    await page.getByLabel("Tên tài khoản").fill("admin");
    await page.getByLabel("Mật khẩu", { exact: true }).fill(app.secrets.masterPassword);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    await page.getByRole("tab", { name: "Thiết kế", exact: true }).click();
    await page.getByRole("button", { name: "Thêm nhãn", exact: true }).click();
    await page.getByLabel("Văn bản VI").fill("Phiên bản mới");
    await page.getByRole("button", { name: "Vị trí tr", exact: true }).click();
    await page.evaluate(() => scrollTo(0, 0));
    const shell = await page.locator(".a-main").boundingBox();
    const title = await page
      .getByRole("heading", { name: "Sửa trang chiếu", exact: true })
      .boundingBox();
    const topbar = await page.locator(".a-topbar").boundingBox();
    assert.ok(
      title.x >= shell.x && title.y >= topbar.y + topbar.height,
      "editor header remains inside the admin workspace below the top bar",
    );
    if (out) await page.screenshot({ path: join(out, "designer-desktop.png") });
    await page.getByRole("group", { name: "Chữ", exact: true }).scrollIntoViewIfNeeded();
    if (out) await page.screenshot({ path: join(out, "designer-desktop-properties.png") });
    await page.getByRole("button", { name: "Mobile", exact: true }).click();
    await page.getByRole("button", { name: "Vị trí bc", exact: true }).click();
    await page.getByLabel("Cỡ chữ").selectOption("sm");
    await page.evaluate(() => scrollTo(0, 0));
    if (out) await page.screenshot({ path: join(out, "designer-mobile.png") });
    await page.getByRole("group", { name: "Chữ", exact: true }).scrollIntoViewIfNeeded();
    if (out) await page.screenshot({ path: join(out, "designer-mobile-properties.png") });
    await page.getByRole("button", { name: "Lưu trang chiếu", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Đã lưu trang chiếu." }).waitFor();
    const saved = await app.request(`/hero-slides/${row.id}`);
    assert.equal(saved.design.elements.at(-1).text, "Phiên bản mới");
    assert.equal(saved.design.elements.at(-1).mobile.place, "bc");
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      await page.goto(app.baseUrl + "/");
      await page.locator("[data-hero-custom]").waitFor();
      await page.getByText("Phiên bản mới", { exact: true }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "Thiết kế của tôi" }).count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const badge = page.locator(`[data-design-element="${saved.design.elements.at(-1).id}"]`);
      assert.equal(await badge.evaluate((el) => getComputedStyle(el).fontSize), "14px");
      if (out)
        await page.screenshot({ path: join(out, `designer-public-${width}.png`), fullPage: true });
    }
    const currentBlock = await app.request(`/homepage/blocks/${blockId}`);
    await app.request(`/homepage/blocks/${blockId}`, "PUT", {
      revision: currentBlock.revision,
      enabled: true,
      position: 0,
      settings: { ...currentBlock.settings, autoplay: true, delayMs: 15000 },
    });
    const designed = await app.request(`/hero-slides/${row.id}`);
    const bottomDesign = {
      ...designed.design,
      elements: designed.design.elements
        .filter((element) => element.type === "primary")
        .map((element) => ({
          ...element,
          place: "bc",
          mobile: { ...element.mobile, place: "bc" },
        })),
    };
    await app.request(`/hero-slides/${row.id}`, "PUT", {
      revision: designed.revision,
      design: bottomDesign,
    });
    await app.request("/hero-slides", "POST", {
      blockId,
      title: "Trang chiếu thứ hai",
      active: true,
      imageDesktop: "/catalogue/greeting-cards-main.jpg",
      design: bottomDesign,
      primaryText: "Khám phá",
      primaryUrl: "/products",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(app.baseUrl + "/");
    await page.locator(".floating-contact").waitFor();
    const pause = page.locator(".hero-pause");
    await pause.focus();
    assert.ok(await pause.evaluate((el) => el.matches(":focus-visible")));
    const pauseBox = await pause.boundingBox();
    const ctaBox = await page
      .locator(`[data-hero-custom][data-hero-slide-id="${row.id}"] .hd-button`)
      .first()
      .boundingBox();
    assert.ok(
      ctaBox.y + ctaBox.height <= pauseBox.y,
      "bottom CTA clears keyboard-focused pause with floating contact",
    );
    if (out) await page.screenshot({ path: join(out, "designer-controls-clearance-390.png") });
    console.log(
      "HERO_DESIGNER_OK admin save; desktop/mobile overrides; public1440/390/320; overflow=0",
    );
  } finally {
    await browser.close();
  }
}
