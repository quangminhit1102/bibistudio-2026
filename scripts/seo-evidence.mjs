import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { PNG } from "pngjs";
import { chromium, devices } from "playwright";
import { isMain } from "./runtime.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const epoch = new Date("2026-11-29T12:00:00Z");
const duplicate = "Unexpected duplicate view-transition-name: product-sai-gon-map-notebook";
const aborted = "Transition was aborted because of invalid state. Animation start failed";
const snapshot = "Transition was aborted because of invalid state. Snapshot capture failed";

export const SEO_ROUTES = [
  "/",
  "/products",
  "/products/notebooks",
  "/products/bun-bo-hue-notebook",
  "/collections",
  "/collections/explore-vietnam",
  "/blog",
  "/blog/5-thoi-quen-viet-tay-de-song-cham-hon",
  "/about",
  "/contact",
];

export function assertSourceIdentity(sources, { baselineSha, candidateSha, controlRun = false }) {
  if (
    ![baselineSha, candidateSha].every((sha) => /^[a-f0-9]{40}$/.test(sha)) ||
    baselineSha === candidateSha ||
    sources[0]?.sourceSha !== baselineSha ||
    sources[1]?.sourceSha !== (controlRun ? baselineSha : candidateSha)
  )
    throw new Error("Evidence sources do not match pinned main and branch HEAD under test");
}

export function assertMediaIdentity(before, after) {
  const canonical = (value) =>
    JSON.stringify(Object.entries(value ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  if (!before || !after || canonical(before) !== canonical(after))
    throw new Error("Unapproved candidate media bytes differ from main");
}

export function assertFullBranchEvidence(manifest) {
  const expected = SEO_ROUTES.flatMap((path) =>
    ["desktop", "mobile"].map((device) => path + ":" + device),
  ).sort();
  const actual = manifest.cases.map((entry) => entry.path + ":" + entry.device).sort();
  if (
    manifest.comparisonRole !== "branch" ||
    manifest.sources[0].sourceSha === manifest.sources[1].sourceSha ||
    manifest.status !== "ZERO_PIXELS_VIDEO_REVIEW_REQUIRED" ||
    JSON.stringify(expected) !== JSON.stringify(actual) ||
    manifest.cases.some((entry) => entry.verdict !== "PIXELS_MATCH_VIDEO_REVIEW_REQUIRED")
  )
    throw new Error("Full ten-route, two-device branch comparison required");
}

export function unoccludedMapPixels(points) {
  if (!points.length) return [];
  const active = document.activeElement;
  if (active && !["BODY", "IFRAME"].includes(active.tagName)) {
    const style = getComputedStyle(active);
    if (style.outlineStyle !== "none" || style.boxShadow !== "none") return [];
  }
  const restored = [];
  try {
    for (const node of document.querySelectorAll("*")) {
      if (getComputedStyle(node).pointerEvents !== "none") continue;
      let visible = true;
      for (let parent = node; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          Number(style.opacity) === 0
        ) {
          visible = false;
          break;
        }
      }
      if (!visible) continue;
      restored.push([node, node.getAttribute("style")]);
      node.style.setProperty("pointer-events", "auto", "important");
    }
    return points
      .filter(([x, y]) => {
        const node = document.elementFromPoint(x + 0.5, y + 0.5);
        if (node?.tagName !== "IFRAME") return false;
        const url = new URL(node.src);
        return (
          url.origin !== location.origin &&
          url.protocol === "https:" &&
          ["www.google.com", "maps.google.com", "google.com"].includes(url.hostname) &&
          (url.pathname === "/maps" || url.pathname.startsWith("/maps/"))
        );
      })
      .map(([x, y]) => x + ":" + y);
  } finally {
    for (const [node, style] of restored) {
      if (style === null) node.removeAttribute("style");
      else node.setAttribute("style", style);
    }
  }
}

export function isMapsTimingBeacon(method, url) {
  return (
    ["POST", "OPTIONS"].includes(method) &&
    url === "https://maps.googleapis.com/maps_api_js_slo/log?hasfast=true"
  );
}

export function classifyBaselineErrors(path, errors, snapshotReproduced = false) {
  const result = errors.map((error) => ({ ...error, knownBaseline: false }));
  if (path !== "/") return result;
  for (const role of ["baseline", "candidate"]) {
    const consoles = result.filter(
      (error) => error.role === role && error.type === "console" && error.message === duplicate,
    );
    const failures = result.filter(
      (error) =>
        error.role === role &&
        error.type === "pageerror" &&
        (error.message === aborted || (snapshotReproduced && error.message === snapshot)),
    );
    for (let i = 0; i < Math.min(consoles.length, failures.length); i++)
      consoles[i].knownBaseline = failures[i].knownBaseline = true;
  }
  return result;
}

export function classifyCaptureErrors(
  path,
  errors,
  sameMain = false,
  snapshotReproduced = false,
  mainErrors = [],
) {
  const reference = sameMain ? errors : mainErrors;
  const signatures = [
    ["console", duplicate],
    ["pageerror", aborted],
    ["pageerror", snapshot],
  ];
  const counts = (items, role) =>
    signatures.map(
      ([type, message]) =>
        items.filter(
          (error) => error.role === role && error.type === type && error.message === message,
        ).length,
    );
  const baselineCounts = counts(reference, "baseline");
  const reproduced =
    path === "/" &&
    baselineCounts.some(Boolean) &&
    JSON.stringify(baselineCounts) === JSON.stringify(counts(reference, "candidate"));
  return classifyBaselineErrors(path, errors, snapshotReproduced).map((error) => {
    if (
      path === "/" &&
      signatures.some(([type, message]) => error.type === type && error.message === message)
    )
      return {
        ...error,
        knownBaseline:
          error.knownBaseline &&
          reproduced &&
          JSON.stringify(baselineCounts) === JSON.stringify(counts(errors, error.role)),
      };
    if (sameMain || error.role === "candidate") {
      if (!sameMain && error.role === "candidate") return { ...error, knownBaseline: false };
    }
    if (
      path.startsWith("/blog/") &&
      error.type === "console" &&
      error.message === "Failed to load resource: net::ERR_UNKNOWN_URL_SCHEME" &&
      error.url?.startsWith("bibi-media:")
    )
      return { ...error, knownBaseline: true };
    return error;
  });
}

export function compareGatedFrames(beforePng, afterPng, beforeMaps, afterMaps, unoccluded) {
  const maps = (items) =>
    items
      .filter((box) => {
        const url = new URL(box.src);
        return (
          box.crossOrigin === true &&
          url.protocol === "https:" &&
          ["www.google.com", "maps.google.com", "google.com"].includes(url.hostname) &&
          (url.pathname === "/maps" || url.pathname.startsWith("/maps/"))
        );
      })
      .map((box) => {
        const { src, x, y, width, height, interior } = box;
        if (
          ![
            x,
            y,
            width,
            height,
            interior?.left,
            interior?.top,
            interior?.right,
            interior?.bottom,
          ].every(Number.isFinite) ||
          width < 0 ||
          height < 0 ||
          interior.left < x ||
          interior.top < y ||
          interior.right > x + width ||
          interior.bottom > y + height ||
          interior.right < interior.left ||
          interior.bottom < interior.top
        )
          throw new Error("Invalid Google Maps iframe identity");
        return { src, x, y, width, height, interior };
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const boxes = maps(beforeMaps);
  if (JSON.stringify(boxes) !== JSON.stringify(maps(afterMaps)))
    throw new Error("Google Maps iframe identity differs between frame sides");
  const raw = compareFrames(beforePng, afterPng),
    a = PNG.sync.read(beforePng),
    b = PNG.sync.read(afterPng);
  let gatedDifferingPixels = 0,
    gatedMaxChannelDelta = 0,
    excludedPixels = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      if (
        (!unoccluded || unoccluded.has(x + ":" + y)) &&
        boxes.some(
          ({ interior: box }) =>
            x + 0.5 > box.left && y + 0.5 > box.top && x + 0.5 < box.right && y + 0.5 < box.bottom,
        )
      ) {
        excludedPixels++;
        continue;
      }
      const offset = (y * a.width + x) * 4;
      let changed = false;
      for (let channel = 0; channel < 4; channel++) {
        const delta = Math.abs(a.data[offset + channel] - b.data[offset + channel]);
        if (delta) changed = true;
        gatedMaxChannelDelta = Math.max(gatedMaxChannelDelta, delta);
      }
      if (changed) gatedDifferingPixels++;
    }
  return {
    ...raw,
    gatedDifferingPixels,
    gatedMaxChannelDelta,
    excludedPixels,
    assertedMaps: boxes,
  };
}

export function compareFrames(beforePng, afterPng) {
  const a = PNG.sync.read(beforePng),
    b = PNG.sync.read(afterPng);
  if (a.width !== b.width || a.height !== b.height) throw new Error("Frame dimensions differ");
  let differingPixels = 0,
    maxChannelDelta = 0;
  for (let pixel = 0; pixel < a.data.length; pixel += 4) {
    let changed = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(a.data[pixel + channel] - b.data[pixel + channel]);
      if (delta) changed = true;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
    }
    if (changed) differingPixels++;
  }
  return { differingPixels, maxChannelDelta };
}

export function differenceBounds(beforePng, afterPng) {
  const a = PNG.sync.read(beforePng),
    b = PNG.sync.read(afterPng);
  if (a.width !== b.width || a.height !== b.height) throw new Error("Frame dimensions differ");
  let left = a.width,
    top = a.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const offset = (y * a.width + x) * 4;
      if ([0, 1, 2, 3].some((channel) => a.data[offset + channel] !== b.data[offset + channel])) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  return right < 0 ? null : { left, top, right, bottom };
}

export function mapOnlyDifference(bounds, before, after) {
  if (!bounds) return false;
  return before.some((box) =>
    after.some(
      (other) =>
        JSON.stringify(box) === JSON.stringify(other) &&
        bounds.left >= box.x &&
        bounds.top >= box.y &&
        bounds.right < box.x + box.width &&
        bounds.bottom < box.y + box.height,
    ),
  );
}

function localOrigin(value) {
  const url = new URL(value);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error("Evidence capture is loopback-only; no production requests permitted");
  return url.origin;
}

async function seek(page) {
  return page.evaluate(() => {
    const now = performance.now();
    window.__seoAnimationOrigins ??= new WeakMap();
    return document.getAnimations().map((animation) => {
      if (!window.__seoAnimationOrigins.has(animation))
        window.__seoAnimationOrigins.set(animation, now);
      animation.pause();
      animation.currentTime = now - window.__seoAnimationOrigins.get(animation);
      const end = animation.effect.getComputedTiming().endTime;
      if (Number.isFinite(end) && animation.currentTime >= end) animation.finish();
      return {
        name: animation.animationName ?? animation.transitionProperty,
        currentTime: animation.currentTime,
      };
    });
  });
}

async function observation(page) {
  return page.evaluate(() => ({
    timeMs: performance.now(),
    scrollY,
    fonts: document.fonts.status,
    maps: [...document.querySelectorAll('iframe[src*="google.com/maps"]')].map((node) => {
      const box = node.getBoundingClientRect();
      return {
        src: node.src,
        crossOrigin: new URL(node.src).origin !== location.origin,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        interior: {
          left: box.left + node.clientLeft * (node.offsetWidth ? box.width / node.offsetWidth : 0),
          top: box.top + node.clientTop * (node.offsetHeight ? box.height / node.offsetHeight : 0),
          right: Math.min(
            box.right,
            box.left +
              (node.clientLeft + node.clientWidth) *
                (node.offsetWidth ? box.width / node.offsetWidth : 0),
          ),
          bottom: Math.min(
            box.bottom,
            box.top +
              (node.clientTop + node.clientHeight) *
                (node.offsetHeight ? box.height / node.offsetHeight : 0),
          ),
        },
      };
    }),
    images: [...document.images].map((image) => ({
      src: new URL(image.currentSrc || image.src, location.href).pathname,
      complete: image.complete,
      width: image.naturalWidth,
    })),
    effects: [
      ...document.querySelectorAll(
        '.reveal,.reveal-paper,.animate-word,.tilt,.cursor-zoom-in,[style*="clip-path"],[style*="translate3d"]',
      ),
    ].map((node) => ({
      class: node.className,
      transform: getComputedStyle(node).transform,
      opacity: getComputedStyle(node).opacity,
      clipPath: getComputedStyle(node).clipPath,
    })),
  }));
}

export async function captureSeoEvidence({
  baselineUrl,
  candidateUrl,
  output,
  resourceManifest,
  onlyRoutes,
  control,
  deterministic = true,
  stopOnFailure = false,
  expectedSources,
  controlRun = false,
}) {
  const origins = [localOrigin(baselineUrl), localOrigin(candidateUrl)];
  if (!resourceManifest)
    throw new Error("A local resource manifest is required; live network is forbidden");
  const sources = await Promise.all(
    origins.map(async (origin) => {
      const response = await fetch(origin + "/__seo-evidence.json");
      if (!response.ok) throw new Error("Missing local fixture/source identity");
      return response.json();
    }),
  );
  assertSourceIdentity(sources, { ...expectedSources, controlRun });
  assertMediaIdentity(sources[0].media, sources[1].media);
  if (
    sources.some(
      (source) =>
        !/^[a-f0-9]{40}$/.test(source.sourceSha) ||
        !source.fixtureId ||
        source.routes?.length !== 10,
    )
  )
    throw new Error("Expected pinned sources and ten real fixture routes");
  if (
    sources[0].fixtureId !== sources[1].fixtureId ||
    JSON.stringify(sources[0].routes) !== JSON.stringify(sources[1].routes)
  )
    throw new Error("Fixture data/routes must match");
  const replayBytes = await readFile(resourceManifest),
    replay = JSON.parse(replayBytes);
  const resources = new Map(replay.resources.map((resource) => [resource.key, resource]));
  const rpcFixtures = new Map();
  for (const resource of replay.resources) {
    const url = resource.key.split(" ")[1];
    if (new URL(url).pathname.startsWith("/$rpc/") && !rpcFixtures.has(url))
      rpcFixtures.set(url, resource);
  }
  await mkdir(output);
  const browser = await chromium.launch({ headless: true });
  const manifest = {
    version: 3,
    comparisonRole: controlRun ? "control" : "branch",
    sources,
    measuredAt: new Date().toISOString(),
    settings: {
      deterministic,
      clock: "install/pauseAt/runFor 50ms steps",
      css: "CDP playbackRate 0 + per-animation virtual elapsed time",
      cache: "disabled",
      network: "loopback and hashed local replay only",
      resourceManifestSha256: hash(replayBytes),
      browser: browser.version(),
      executableSha256: hash(await readFile(chromium.executablePath())),
      fontsSha256: hash(execFileSync("fc-list")),
      motion: "no-preference",
      masks: [],
      gateExclusion:
        "pixel centers strictly inside exact-matched cross-origin Google Maps iframe content boxes only",
      branchErrors:
        "only exact home transition errors with matching per-message counts on both main controls allowed; all others fail; bibi-media article errors main-only",
      tolerance: 0,
      syntheticFixtures: [
        "Google Maps SLO timing beacon POST/OPTIONS returns local CORS 204; non-rendering telemetry only, not vendor telemetry acceptance",
      ],
    },
    resources: [],
    cases: [],
    status: "BLOCKED",
  };
  const images = new Map();
  const persist = () =>
    writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  try {
    for (const [routeIndex, path] of sources[0].routes.entries()) {
      if (onlyRoutes && !onlyRoutes.includes(path)) continue;
      for (const device of ["desktop", "mobile"]) {
        const directory = join(output, `${String(routeIndex).padStart(2, "0")}-${device}-cold`);
        await mkdir(directory);
        const entry = {
          path,
          device,
          scenario: "cold",
          frames: [],
          videos: [],
          errors: [],
          blockers: [],
        };
        manifest.cases.push(entry);
        const contexts = [],
          pages = [],
          pending = new Set();
        const together = (fn) => Promise.all(pages.map(fn));
        const drain = async () => {
          for (let attempt = 0; attempt < 400; attempt++) {
            if (!pending.size) {
              await delay(40);
              if (!pending.size) return;
            }
            await delay(25);
          }
          throw new Error("Offline resource requests did not settle");
        };
        const advance = async (ms) => {
          if (!deterministic) {
            await delay(ms);
            return;
          }
          for (let elapsed = 0; elapsed < ms; elapsed += 50) {
            await together((page) => page.clock.runFor(Math.min(50, ms - elapsed)));
            await delay(20);
            await drain();
            await together(seek);
          }
        };
        const shot = async (label) => {
          await drain();
          if (deterministic) await together(seek);
          const frames = await together(async (page, index) => {
            const file = join(directory, `${index ? "candidate" : "baseline"}-${label}.png`);
            const observed = await observation(page);
            const bytes = await page.screenshot({
              path: file,
              animations: "allow",
              caret: "initial",
            });
            return { file, observed, sha256: hash(bytes), bytes };
          });
          const bounds = differenceBounds(frames[0].bytes, frames[1].bytes);
          const a = PNG.sync.read(frames[0].bytes),
            b = PNG.sync.read(frames[1].bytes);
          const changed = [];
          for (let offset = 0; offset < a.data.length; offset += 4)
            if (
              [0, 1, 2, 3].some((channel) => a.data[offset + channel] !== b.data[offset + channel])
            ) {
              const pixel = offset / 4;
              changed.push([pixel % a.width, Math.floor(pixel / a.width)]);
            }
          const exposed = await together((page) => page.evaluate(unoccludedMapPixels, changed));
          const rightExposed = new Set(exposed[1]);
          const unoccluded = new Set(exposed[0].filter((pixel) => rightExposed.has(pixel)));
          entry.frames.push({
            label,
            bounds,
            ...compareGatedFrames(
              frames[0].bytes,
              frames[1].bytes,
              frames[0].observed.maps,
              frames[1].observed.maps,
              unoccluded,
            ),
            screenshots: frames.map(({ bytes: _bytes, ...frame }) => frame),
          });
        };
        try {
          for (const [index, role] of ["baseline", "candidate"].entries()) {
            const size =
              device === "mobile" ? { width: 390, height: 844 } : { width: 1440, height: 1000 };
            const context = await browser.newContext({
              ...(device === "mobile" ? devices["Pixel 7"] : {}),
              viewport: size,
              deviceScaleFactor: 1,
              reducedMotion: "no-preference",
              locale: "vi-VN",
              timezoneId: "Asia/Ho_Chi_Minh",
              serviceWorkers: "block",
              recordVideo: { dir: directory, size },
            });
            contexts.push(context);
            await context.addInitScript(() =>
              Object.defineProperty(Navigator.prototype, "doNotTrack", { get: () => "1" }),
            );
            await context.route("**/*", async (route) => {
              try {
                const request = route.request(),
                  url = new URL(request.url());
                if (isMapsTimingBeacon(request.method(), url.href)) {
                  const headers = request.headers();
                  return route.fulfill({
                    status: 204,
                    headers: {
                      "access-control-allow-origin": headers.origin ?? "*",
                      "access-control-allow-credentials": "true",
                      "access-control-allow-methods": "POST, OPTIONS",
                      "access-control-allow-headers":
                        headers["access-control-request-headers"] ?? "content-type",
                    },
                  });
                }
                if (url.origin === origins[index]) {
                  if (request.resourceType() !== "image") return route.continue();
                  const key = url.pathname + url.search;
                  if (!images.has(key))
                    images.set(
                      key,
                      (async () => {
                        const responses = await Promise.all(
                          origins.map((origin) => fetch(origin + key, { redirect: "error" })),
                        );
                        if (responses.some((response) => !response.ok))
                          throw new Error("Missing source image: " + key);
                        const bodies = await Promise.all(
                          responses.map(async (response) =>
                            Buffer.from(await response.arrayBuffer()),
                          ),
                        );
                        if (hash(bodies[0]) !== hash(bodies[1]))
                          throw new Error("Unapproved candidate image differs: " + key);
                        manifest.resources.push({
                          key,
                          sha256: hash(bodies[0]),
                          candidateSha256: hash(bodies[1]),
                          status: responses[0].status,
                        });
                        return responses.map((response, roleIndex) => ({
                          status: response.status,
                          contentType:
                            response.headers.get("content-type") ?? "application/octet-stream",
                          body: bodies[roleIndex],
                        }));
                      })(),
                    );
                  return await route.fulfill((await images.get(key))[index]);
                }
                const key = request.method() + " " + url.href + " " + (request.postData() ?? "");
                const resource = rpcFixtures.get(url.href) ?? resources.get(key);
                if (!resource || !/^[a-f0-9]{64}$/.test(resource.sha256))
                  throw new Error(
                    "No offline fixture for " + request.method() + " " + url.origin + url.pathname,
                  );
                const body = await readFile(
                  join(dirname(resourceManifest), "resources", resource.sha256),
                );
                if (hash(body) !== resource.sha256)
                  throw new Error("Offline resource hash mismatch");
                const headers = { ...resource.headers };
                for (const name of ["content-length", "content-encoding", "transfer-encoding"])
                  delete headers[name];
                await route.fulfill({ status: resource.status, headers, body });
              } catch (error) {
                entry.blockers.push(error.message);
                await route.abort().catch(() => {});
              }
            });
            const page = await context.newPage();
            pages.push(page);
            page.on("request", (request) => pending.add(request));
            for (const event of ["requestfinished", "requestfailed"])
              page.on(event, (request) => pending.delete(request));
            for (const type of ["pageerror", "console"])
              page.on(type, (event) => {
                const message =
                  type === "pageerror"
                    ? event.message
                    : event.type() === "error"
                      ? event.text()
                      : null;
                if (message)
                  entry.errors.push({
                    role,
                    type,
                    message,
                    url: type === "console" ? event.location().url : undefined,
                  });
              });
            const cdp = await context.newCDPSession(page);
            await cdp.send("Network.enable");
            await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
            if (deterministic) {
              await page.clock.install({ time: new Date(epoch.getTime() - 1000) });
              await page.clock.pauseAt(epoch);
              await cdp.send("Animation.enable");
              await cdp.send("Animation.setPlaybackRate", { playbackRate: 0 });
            } else await page.clock.setSystemTime(epoch);
          }
          await together((page, index) =>
            page.goto(origins[index] + path, { waitUntil: "load", timeout: 45000 }),
          );
          await drain();
          await together((page) => page.locator("main").first().waitFor());
          await together((page) => page.evaluate(() => document.fonts.ready));
          await shot("initial");
          await advance(2800);
          await shot("settled");
          if (path === "/") {
            await advance(2700);
            await shot("hero-cycle-5500");
            await advance(900);
            await shot("hero-crossfade-900");
            await advance(900);
            await shot("hero-crossfade-1800");
          }
          for (const fraction of [0.3, 0.65, 1]) {
            const y = await pages[0].evaluate(
              (fraction) =>
                Math.round((document.documentElement.scrollHeight - innerHeight) * fraction),
              fraction,
            );
            await together((page) =>
              page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y),
            );
            await advance(1200);
            await shot("scroll-" + fraction);
          }
          if (device === "mobile" && path === "/products/bun-bo-hue-notebook") {
            await together((page) =>
              page
                .locator('button:has(img[style*="view-transition-name"])')
                .filter({ visible: true })
                .first()
                .dispatchEvent("click"),
            );
            await advance(600);
            await shot("gallery-open");
          }
          for (const selector of [".tilt", ".cursor-zoom-in"]) {
            const visible = (page) => page.locator(selector).filter({ visible: true }).first();
            if (!(await visible(pages[0]).count())) continue;
            const y = await visible(pages[0]).evaluate(
              (node) => node.getBoundingClientRect().top + scrollY - 100,
            );
            await together((page) =>
              page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y),
            );
            await advance(1200);
            const box = await visible(pages[0]).boundingBox();
            if (device === "mobile" && selector === ".cursor-zoom-in") {
              await together((page) =>
                page.touchscreen.tap(box.x + box.width * 0.6, box.y + box.height * 0.6),
              );
              await advance(100);
              await together((page) =>
                page.touchscreen.tap(box.x + box.width * 0.6, box.y + box.height * 0.6),
              );
            } else
              await together((page) =>
                page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6),
              );
            await advance(600);
            await shot(selector === ".tilt" ? "tilt" : "magnifier");
            if (selector === ".cursor-zoom-in" && device === "desktop") {
              await together((page) => page.mouse.wheel(0, -160));
              await advance(300);
              await shot("magnifier-scroll");
            }
          }
          if (await pages[0].locator('[role="dialog"]').count()) {
            await together((page) => page.keyboard.press("Escape"));
            await advance(300);
          }
          await together(async (page) => {
            await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
            await page.keyboard.press("Tab");
          });
          await advance(300);
          await shot("focus");
          const destination = path === "/about" ? "/products" : "/about";
          await together((page) =>
            page
              .locator(`a[href="${destination}"]`)
              .filter({ visible: true })
              .first()
              .dispatchEvent("click", { button: 0 }),
          );
          await drain();
          await advance(1800);
          await together((page) =>
            page.waitForURL((url) => url.pathname === destination, { timeout: 5000 }),
          );
          await shot("spa-" + destination.slice(1));
          await together((page) => page.goBack({ waitUntil: "domcontentloaded" }));
          await drain();
          await advance(1800);
          await together((page) =>
            page.waitForURL((url) => url.pathname === path, { timeout: 5000 }),
          );
          await shot("history-back");
        } catch (error) {
          entry.blockers.push(error.stack ?? error.message);
        } finally {
          const videos = pages.map((page) => page.video());
          await Promise.all(contexts.map((context) => context.close()));
          entry.videos = await Promise.all(
            videos.map(async (video, index) => {
              const file = await video.path();
              return {
                role: index ? "candidate" : "baseline",
                file,
                sha256: hash(await readFile(file)),
              };
            }),
          );
          const mainControl = control?.cases.find(
            (item) => item.path === path && item.device === device,
          );
          const reproduced =
            mainControl ?? (sources[0].sourceSha === sources[1].sourceSha ? entry : null);
          const snapshotReproduced =
            !!reproduced &&
            ["baseline", "candidate"].every((role) =>
              reproduced.errors.some((error) => error.role === role && error.message === snapshot),
            );
          entry.errors = classifyCaptureErrors(
            path,
            entry.errors,
            sources[0].sourceSha === sources[1].sourceSha,
            snapshotReproduced,
            mainControl?.errors,
          );
          entry.snapshotReproducedOnMain = snapshotReproduced;
          entry.pixelVerdict =
            entry.frames.length &&
            entry.frames.every((frame) => frame.gatedDifferingPixels === 0) &&
            !entry.blockers.length
              ? "ZERO"
              : "DIFFERENT_OR_BLOCKED";
          entry.verdict =
            entry.pixelVerdict === "ZERO" && entry.errors.every((error) => error.knownBaseline)
              ? "PIXELS_MATCH_VIDEO_REVIEW_REQUIRED"
              : "BLOCKED";
          await persist();
          console.log(
            `SEO_PARITY ${path} ${device}: ${entry.pixelVerdict}; ${entry.frames.length} pairs; differences ${entry.frames
              .filter((frame) => frame.differingPixels)
              .map((frame) => frame.label + ":" + frame.differingPixels)
              .join(",")}; blockers ${entry.blockers.length}`,
          );
        }
        if (stopOnFailure && entry.verdict === "BLOCKED")
          throw new Error("Main-to-main control failed: " + path + " " + device);
      }
    }
  } finally {
    await browser.close();
    await persist();
  }
  manifest.status =
    !onlyRoutes &&
    manifest.cases.length === SEO_ROUTES.length * 2 &&
    manifest.cases.every((entry) => entry.verdict === "PIXELS_MATCH_VIDEO_REVIEW_REQUIRED")
      ? "ZERO_PIXELS_VIDEO_REVIEW_REQUIRED"
      : "BLOCKED";
  await persist();
  return manifest;
}

export async function pairEvidenceVideos(videos, output) {
  if (videos.length !== 2) throw new Error("A baseline/candidate video pair is required");
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      videos[0].file,
      "-i",
      videos[1].file,
      "-filter_complex",
      "[0:v]setpts=PTS-STARTPTS[b];[1:v]setpts=PTS-STARTPTS[c];[b][c]hstack=shortest=1[v]",
      "-map",
      "[v]",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-cpu-used",
      "8",
      "-threads",
      "2",
      "-b:v",
      "2M",
      "-an",
      output,
    ],
    { timeout: 120000 },
  );
  return {
    file: output,
    sha256: hash(await readFile(output)),
    timing: "native recording PTS, equal playback start; no speed changes",
  };
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      "baseline-url": { type: "string" },
      "candidate-url": { type: "string" },
      output: { type: "string" },
      "resource-manifest": { type: "string" },
      "main-sha": { type: "string" },
      "branch-sha": { type: "string" },
    },
  });
  if (
    !values["baseline-url"] ||
    !values["candidate-url"] ||
    !values.output ||
    !values["resource-manifest"]
  )
    throw new Error(
      "Usage: --baseline-url <loopback-url> --candidate-url <loopback-url> --output <new-directory> --resource-manifest <local-manifest>",
    );
  const result = await captureSeoEvidence({
    baselineUrl: values["baseline-url"],
    candidateUrl: values["candidate-url"],
    output: resolve(values.output),
    resourceManifest: resolve(values["resource-manifest"]),
    expectedSources: { baselineSha: values["main-sha"], candidateSha: values["branch-sha"] },
  });
  console.log("SEO_PARITY_" + result.status);
  if (result.status !== "BLOCKED") assertFullBranchEvidence(result);
  process.exitCode = result.status === "BLOCKED" ? 1 : 0;
}
