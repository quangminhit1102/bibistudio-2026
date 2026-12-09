import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

export async function assertHeroTransitions({ app, blockId, heroDefaults, artifactDir, out }) {
  const browser = await chromium.launch();
  try {
    for (let i = 0; i < 3; i++)
      await app.request("/hero-slides", "POST", {
        blockId,
        active: true,
        title: "Thiệp giấy",
        imageDesktop: [
          "/catalogue/greeting-cards-main.jpg",
          "/catalogue/motivation-notebooks-main.jpeg",
          "/catalogue/pressed-flower-cards-main.jpg",
        ][i],
        alt: "Thiệp giấy",
      });
    for (const width of [1440, 390])
      for (const layout of ["classic", "split", "fullwidth", "center", "showcase", "editorial", "custom"])
        for (const effect of ["fade", "slide", "zoom", "parallax"]) {
          const block = await app.request(`/homepage/blocks/${blockId}`);
          await app.request(`/homepage/blocks/${blockId}`, "PUT", {
            revision: block.revision,
            enabled: true,
            position: 0,
            settings: { ...heroDefaults, layout, effect, autoplay: false },
          });
          const page = await browser.newPage({
            viewport: { width, height: width === 1440 ? 900 : 844 },
            reducedMotion: "no-preference",
          });
          try {
            await page.addInitScript(() => {
              window.requestIdleCallback = () => 0;
              window.cancelIdleCallback = () => {};
            });
            await page.route("**/catalogue/**", async (route) => {
              const response = await route.fetch();
              await new Promise((resolve) => setTimeout(resolve, 800));
              await route.fulfill({
                response,
                headers: { ...response.headers(), "cache-control": "no-store" },
              });
            });
            await page.goto(app.baseUrl + "/");
            await page.locator(".hero-next").waitFor();
            await page.locator("[data-hero-image]").first().scrollIntoViewIfNeeded();
            await page.waitForFunction(() =>
              [...document.querySelectorAll("[data-hero-image] img")].every(
                (img) => img.complete && img.naturalWidth,
              ),
            );
            await page.waitForTimeout(1900);
            await page.evaluate(() => {
              window.heroFrames = [];
              window.heroSampling = true;
              const sample = (time) => {
                const images = [...document.querySelectorAll("[data-hero-image] img")].map(
                  (img) => {
                    let opacity = 1;
                    for (
                      let el = img;
                      el && !el.matches("[data-hero-image]");
                      el = el.parentElement
                    )
                      opacity *= Number(getComputedStyle(el).opacity);
                    return {
                      src: img.currentSrc,
                      opacity,
                      ownOpacity: Number(getComputedStyle(img).opacity),
                      loading: img.classList.contains("img-loading"),
                      ready: img.complete && img.naturalWidth > 0,
                    };
                  },
                );
                window.heroFrames.push({ time, images });
                if (window.heroSampling) requestAnimationFrame(sample);
              };
              requestAnimationFrame(sample);
            });
            for (const selector of [".hero-next", ".hero-dot:last-child", ".hero-previous"]) {
              await page.locator(selector).click();
              await page.waitForTimeout(layout === "classic" ? 1900 : 850);
            }
            for (let i = 0; i < 5; i++) {
              await page.locator(".hero-next").click({ force: true });
              await page.waitForTimeout(60);
            }
            await page.waitForTimeout(1900);
            assert.equal(
              await page.locator(".hero-dot").first().getAttribute("aria-current"),
              "true",
              "rapid clicks keep the last selected index",
            );
            if (layout !== "classic" || effect !== "fade")
              assert(
                (await page.locator("[data-hero-effect] img").getAttribute("src")).includes(
                  "greeting-cards-main",
                ),
                "the last selected image becomes visible",
              );
            const frames = await page.evaluate(() => {
              window.heroSampling = false;
              return window.heroFrames;
            });
            const key = `${layout}-${effect}-${width}`;
            if (out) {
              await mkdir(out, { recursive: true });
              await writeFile(join(out, key + ".json"), JSON.stringify({ artifactDir, frames }));
            }
            assert(frames.length > 30, `${key}: real animation frames sampled`);
            const minimumCoverage = Math.min(
              ...frames.map(
                (frame) =>
                  1 -
                  frame.images.reduce(
                    (uncovered, img) => uncovered * (1 - (img.ready ? img.opacity : 0)),
                    1,
                  ),
              ),
            );
            assert(minimumCoverage >= 0.05, `${key}: no blank image frame`);
            if (layout !== "classic" || effect !== "fade")
              assert(
                frames.some((frame) => frame.images.some((img) => !img.ready && img.opacity === 0)),
                `${key}: cold incoming image was sampled while held invisible`,
              );
            if (layout !== "classic" || effect !== "fade")
              assert(
                frames.every((frame) =>
                  frame.images.every((img) => img.ownOpacity === 1 && !img.loading),
                ),
                `${key}: image opacity never restarts beneath the slide animation`,
              );
            console.log(
              "HERO_TRANSITION_FRAMES_OK",
              key,
              frames.length,
              "minimumCoverage",
              minimumCoverage,
            );
          } finally {
            await page.close();
          }
        }
  } finally {
    await browser.close();
  }
}
