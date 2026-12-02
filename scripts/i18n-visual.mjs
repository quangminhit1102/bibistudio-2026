import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { resolve, join, relative, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import { SEO_ROUTES, classifyBaselineErrors } from "./seo-evidence.mjs";
import { isMain } from "./runtime.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");

export function normalizeBuildIdentity(html, replacements) {
  const keys = Object.keys(replacements);
  assert(keys.every((key) => key && typeof replacements[key] === "string" && replacements[key]));
  if (!keys.length) return html;
  const pattern = keys
    .sort((a, b) => b.length - a.length)
    .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return html.replace(new RegExp(pattern.join("|"), "g"), (key) => replacements[key]);
}

function inside(dir, name) {
  assert.equal(typeof name, "string", "Missing evidence filename");
  const path = resolve(dir, name);
  const part = relative(resolve(dir), path);
  assert(part && !part.startsWith("..") && !isAbsolute(part), "Unsafe evidence filename");
  return path;
}

function validate(manifest) {
  assert.equal(manifest.schema, 1);
  assert.match(manifest.sourceSha, /^[a-f0-9]{40}$/);
  for (const name of ["chromeSha256", "fixtureIdentity", "mediaIdentity", "fontsSha256"])
    assert(manifest.environment?.[name], "Missing environment identity: " + name);
  assert(manifest.cases?.length, "Empty capture");
  assert.equal(new Set(manifest.cases.map((entry) => entry.key)).size, manifest.cases.length);
  for (const entry of manifest.cases) {
    assert.equal(entry.key, `${entry.path}:${entry.device}:${entry.state}`);
    assert(entry.viewport?.width > 0 && entry.viewport?.height > 0);
    assert(Array.isArray(entry.errors));
    assert(entry.readiness && Array.isArray(entry.readiness.images));
  }
}

export async function compareCaptures(
  baselineDir,
  candidateDir,
  outDir,
  { replacements = {}, baselineErrorsDir } = {},
) {
  const [before, after] = await Promise.all(
    [baselineDir, candidateDir].map((dir) => json(join(dir, "manifest.json"))),
  );
  validate(before);
  validate(after);
  let control;
  if (baselineErrorsDir) {
    assert.notEqual(
      resolve(baselineErrorsDir),
      resolve(baselineDir),
      "Independent main capture required",
    );
    control = await json(join(baselineErrorsDir, "manifest.json"));
    validate(control);
    assert.equal(control.sourceSha, before.sourceSha, "Error reproduction must be pinned main");
    assert.deepEqual(control.environment, before.environment);
  }
  assert.deepEqual(before.environment, after.environment, "Capture environment/fixture differs");
  assert.deepEqual(
    before.cases.map((entry) => entry.key).sort(),
    after.cases.map((entry) => entry.key).sort(),
    "Capture states differ",
  );
  const result = {
    status: "MATCH",
    baselineSha: before.sourceSha,
    candidateSha: after.sourceSha,
    replacements,
    cases: [],
  };
  for (const entry of before.cases) {
    const other = after.cases.find((candidate) => candidate.key === entry.key);
    assert.deepEqual(entry.viewport, other.viewport, "Viewport differs");
    const differences = [];
    for (const field of ["response", "head", "dom"]) {
      const [a, b] = await Promise.all(
        [
          [baselineDir, entry],
          [candidateDir, other],
        ].map(([dir, item]) => readFile(inside(dir, item.files[field]), "utf8")),
      );
      if ((field === "response" ? normalizeBuildIdentity(a, replacements) : a) !== b)
        differences.push(field);
    }
    const [a, b] = await Promise.all(
      [
        [baselineDir, entry],
        [candidateDir, other],
      ].map(async ([dir, item]) =>
        PNG.sync.read(await readFile(inside(dir, item.files.screenshot))),
      ),
    );
    let changedPixels = 0;
    if (a.width !== b.width || a.height !== b.height) {
      changedPixels = Math.max(a.width * a.height, b.width * b.height);
    } else {
      for (let i = 0; i < a.data.length; i += 4)
        if (a.data.subarray(i, i + 4).compare(b.data.subarray(i, i + 4))) changedPixels++;
    }
    if (changedPixels) differences.push("pixels");
    const reproduction = control?.cases.find((item) => item.key === entry.key);
    const isKnownPair = (item) =>
      item?.errors.length === 2 &&
      classifyBaselineErrors(
        item.path,
        item.errors.map((error) => ({ ...error, role: "baseline" })),
      ).every((error) => error.knownBaseline);
    const knownBaselineErrors = [entry, other, reproduction].every(isKnownPair);
    if ([entry, other].some((item) => item.errors.length) && !knownBaselineErrors)
      differences.push("browserErrors");
    if (
      [entry, other].some(
        (item) =>
          item.readiness.fonts !== "loaded" ||
          item.readiness.images.some((image) => !image.complete || image.naturalWidth <= 0),
      )
    )
      differences.push("readiness");
    if (differences.length) result.status = "DIFFERENT";
    result.cases.push({ key: entry.key, changedPixels, differences, knownBaselineErrors });
  }
  await mkdir(outDir, { recursive: true });
  await save(join(outDir, "comparison.json"), result);
  return result;
}

export async function responseResource(response) {
  const resource = {
    url: response.url(),
    status: response.status(),
    type: response.request().resourceType(),
    contentType: response.headers()["content-type"],
  };
  if (resource.status >= 300 && resource.status < 400)
    return { ...resource, location: response.headers().location, body: null };
  const body = await response.body();
  return { ...resource, body, sha256: hash(body) };
}

export async function settleMotion(page) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => Number.isFinite(animation.effect.getTiming().iterations))
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
}

async function settle(page) {
  await page.locator("main h1").waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images]
        .filter((image) => {
          const box = image.getBoundingClientRect();
          return box.top < innerHeight && box.bottom > 0 && box.width > 0;
        })
        .map((image) => image.decode()),
    );
  });
}

export async function capture({ baseUrl, outDir, sourceRoot, fixtureManifest }) {
  assert(
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname),
    "Capture requires a local isolated server",
  );
  await mkdir(outDir, { recursive: true });
  try {
    await stat(join(outDir, "manifest.json"));
    throw new Error("Refusing to overwrite an immutable capture");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const fixture = await json(fixtureManifest);
  const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: sourceRoot,
    encoding: "utf8",
  }).trim();
  assert.equal(
    execFileSync("git", ["status", "--porcelain"], { cwd: sourceRoot, encoding: "utf8" }).trim(),
    "",
    "Source worktree must be clean",
  );
  assert.equal(fixture.sourceSha, sourceSha, "Artifact/source identity mismatch");
  const manifest = {
    schema: 1,
    sourceSha,
    sourceRoot,
    baseUrl,
    fixture,
    environment: {
      fixtureIdentity: fixture.fixtureIdentity,
      mediaIdentity: fixture.mediaIdentity,
      chromeSha256: hash(await readFile(chromium.executablePath())),
      fontsSha256: hash(execFileSync("fc-list")),
    },
    resources: [],
    cases: [],
  };
  const browser = await chromium.launch({ headless: true });
  manifest.chromeVersion = browser.version();
  const persist = () => save(join(outDir, "manifest.json"), manifest);
  const resources = new Map();
  await mkdir(join(outDir, "resources"), { recursive: true });
  try {
    for (const [routeIndex, path] of SEO_ROUTES.entries()) {
      for (const device of ["mobile", "desktop"]) {
        const viewport =
          device === "mobile" ? { width: 412, height: 823 } : { width: 1440, height: 1000 };
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: 1,
          locale: "vi-VN",
          timezoneId: "Asia/Ho_Chi_Minh",
          reducedMotion: "no-preference",
          serviceWorkers: "block",
        });
        const page = await context.newPage();
        const errors = [],
          pending = new Set();
        page.on("pageerror", (error) => errors.push({ type: "pageerror", message: error.message }));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push({ type: "console", message: message.text() });
        });
        page.on("response", (response) => {
          const request = response.request();
          if (["document", "image", "font", "stylesheet"].includes(request.resourceType())) {
            const job = (async () => {
              try {
                const { body, ...resource } = await responseResource(response);
                if (body) await writeFile(join(outDir, "resources", resource.sha256), body);
                resources.set(response.url(), resource);
              } catch (error) {
                errors.push({ type: "resource", url: response.url(), message: error.message });
              }
            })();
            pending.add(job);
            job.finally(() => pending.delete(job));
          }
        });
        try {
          await page.clock.install({ time: new Date("2026-11-29T12:00:00Z") });
          const response = await page.goto(baseUrl + path, { waitUntil: "networkidle" });
          assert.equal(response.status(), 200, "Public baseline route must return 200: " + path);
          const raw = await response.text();
          const serverHead = raw.match(/<head\b[^>]*>[\s\S]*?<\/head>/i)?.[0];
          assert(serverHead, "Missing server-rendered head");
          await settle(page);
          await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
          const checkpoint = await page.evaluate(() => Date.now());
          const shot = async (state, elapsed) => {
            await settle(page);
            await settleMotion(page);
            const prefix = `${String(routeIndex).padStart(2, "0")}-${device}-${state}`;
            const files = {
              response: prefix + ".response.html",
              head: prefix + ".head.html",
              dom: prefix + ".dom.html",
              screenshot: prefix + ".png",
              body: prefix + ".body.html",
              clientHead: prefix + ".client-head.html",
            };
            const observed = await page.evaluate(() => {
              const images = [...document.images]
                .filter((image) => {
                  const box = image.getBoundingClientRect();
                  return box.top < innerHeight && box.bottom > 0 && box.width > 0;
                })
                .map((image) => ({
                  src: image.currentSrc,
                  complete: image.complete,
                  naturalWidth: image.naturalWidth,
                }));
              return {
                dom: document.querySelector("#root").outerHTML,
                body: document.body.outerHTML,
                head: document.head.outerHTML,
                readiness: { fonts: document.fonts.status, images },
                activeSlides: [
                  ...document.querySelectorAll('[role="group"] [aria-current="true"]'),
                ].map((node) => node.getAttribute("aria-label")),
                virtualNow: Date.now(),
              };
            });
            await Promise.all([
              writeFile(join(outDir, files.response), raw),
              writeFile(join(outDir, files.head), serverHead),
              writeFile(join(outDir, files.clientHead), observed.head),
              writeFile(join(outDir, files.dom), observed.dom),
              writeFile(join(outDir, files.body), observed.body),
              page.screenshot({
                path: join(outDir, files.screenshot),
                animations: "allow",
                caret: "initial",
              }),
            ]);
            const screenshot = PNG.sync.read(await readFile(join(outDir, files.screenshot)));
            manifest.cases.push({
              key: `${path}:${device}:${state}`,
              path,
              device,
              state,
              viewport,
              files,
              readiness: observed.readiness,
              checkpoint,
              elapsed,
              virtualNow: observed.virtualNow,
              activeSlides: observed.activeSlides,
              errors: [...errors],
              responseSha256: hash(raw),
              domSha256: hash(observed.dom),
              pixelCount: screenshot.width * screenshot.height,
            });
            await persist();
          };
          await shot("initial", 0);
          if (path === "/") {
            await page.clock.runFor(5500);
            await shot("carousel-5500", 5500);
            if (device === "mobile")
              await page
                .getByRole("button", { name: "Mở menu", exact: true })
                .click({ force: true });
            else await page.locator('header nav a[href="/products"]').hover({ force: true });
            await page.clock.runFor(400);
            await shot("menu", 5900);
            if (device === "mobile")
              await page
                .getByRole("button", { name: "Đóng menu", exact: true })
                .click({ force: true });
            else await page.mouse.move(1400, 900);
            await page
              .getByRole("button", { name: "Tìm sản phẩm", exact: true })
              .click({ force: true });
            await page.getByRole("textbox").fill("sổ");
            await page.clock.runFor(600);
            await shot("search", 6500);
          }
          if (path === "/products/bun-bo-hue-notebook") {
            await page
              .getByRole("button", {
                name: device === "mobile" ? "Xem ảnh 1 toàn màn hình" : "Xem toàn màn hình",
                exact: true,
              })
              .click({ force: true });
            await page.clock.runFor(400);
            await shot("gallery", 400);
            await page.keyboard.press("ArrowRight");
            await page.clock.runFor(400);
            await shot("gallery-next", 800);
          }
          await Promise.all(pending);
          for (const entry of manifest.cases.filter(
            (entry) => entry.path === path && entry.device === device,
          ))
            entry.errors = [...errors];
        } finally {
          await context.close();
        }
      }
    }
    manifest.resources = [...resources.values()];
    validate(manifest);
    manifest.status = manifest.cases.some((entry) => entry.errors.length)
      ? "CAPTURED_WITH_ERRORS"
      : "CAPTURED";
    await persist();
    return manifest;
  } finally {
    manifest.resources = [...resources.values()];
    await persist();
    await browser.close();
  }
}

if (isMain(import.meta.url)) {
  const {
    positionals: [command],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(
      [
        "base-url",
        "out",
        "baseline",
        "candidate",
        "source-root",
        "fixture-manifest",
        "replacements",
        "baseline-errors",
      ].map((key) => [key, { type: "string" }]),
    ),
  });
  if (command === "capture") {
    const result = await capture({
      baseUrl: values["base-url"],
      outDir: resolve(values.out),
      sourceRoot: resolve(values["source-root"] ?? "."),
      fixtureManifest: resolve(values["fixture-manifest"]),
    });
    console.log("I18N_CAPTURE", result.status, result.cases.length);
  } else if (command === "compare") {
    const result = await compareCaptures(
      resolve(values.baseline),
      resolve(values.candidate),
      resolve(values.out),
      {
        replacements: values.replacements ? await json(values.replacements) : {},
        baselineErrorsDir: values["baseline-errors"],
      },
    );
    console.log(
      "I18N_COMPARISON",
      result.status,
      JSON.stringify({
        cases: result.cases.length,
        changedPixels: result.cases.reduce((sum, entry) => sum + entry.changedPixels, 0),
      }),
    );
    if (result.status !== "MATCH") process.exitCode = 1;
  } else
    throw new Error(
      "Usage: i18n-visual.mjs capture --base-url URL --out DIR --source-root DIR --fixture-manifest FILE | compare --baseline DIR --candidate DIR --out DIR [--replacements FILE]",
    );
}
