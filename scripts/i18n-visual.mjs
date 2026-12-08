import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, stat, readdir } from "node:fs/promises";
import { resolve, join, relative, isAbsolute, dirname } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import { SEO_ROUTES, classifyBaselineErrors } from "./seo-evidence.mjs";
import { isMain } from "./runtime.mjs";
import { JSDOM } from "jsdom";
import { homeVariant, validateHomeContract } from "./i18n-hero-controls.mjs";
import { approvedViHead } from "../tests/fixtures/i18n-seo/head-delta.mjs";
import {
  baselineSha as pr3BaselineSha,
  digest,
  withoutPublication,
  caseVariant,
  enabledSelector,
} from "../tests/fixtures/i18n-translations/delta.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");

export function headParts(html, replacements, preserveOrder = false) {
  const document = new JSDOM(html, { includeNodeLocations: true });
  assert(!document.window.document.body.innerHTML.trim(), "Parsed content outside head");
  const assets = [],
    nodes = [];
  for (const node of document.window.document.head.childNodes) {
    const location = document.nodeLocation(node);
    if (!location || (node.nodeType === 3 && !node.textContent.trim())) continue;
    const raw = html.slice(location.startOffset, location.endOffset);
    const sourceAttribute = node.nodeName === "SCRIPT" ? "src" : "href";
    const originalPath = node.getAttribute?.(sourceAttribute) ?? "";
    const path = Object.hasOwn(replacements, originalPath)
      ? replacements[originalPath]
      : originalPath;
    const attributeLocation = location.attrs?.[sourceAttribute];
    const attributeText = attributeLocation
      ? html.slice(attributeLocation.startOffset, attributeLocation.endOffset)
      : "";
    const attributeValue = /^((?:src|href)\s*=\s*)(["']?)(.*?)\2$/is.exec(attributeText);
    const bundled = /^\/assets\/[\w./-]+\.(?:m?js|css)$/.test(path);
    const scriptPreload =
      node.nodeName === "LINK" &&
      node.getAttribute("rel") === "modulepreload" &&
      node.getAttribute("as") === "script";
    const attributes =
      node.nodeName === "SCRIPT"
        ? ["type", "src", "crossorigin", "integrity"]
        : ["rel", "href", "crossorigin", "integrity", ...(scriptPreload ? ["as"] : [])];
    const asset =
      bundled &&
      attributeValue?.[3] === originalPath &&
      !node.textContent &&
      [...node.attributes].every(({ name }) => attributes.includes(name)) &&
      ((node.nodeName === "SCRIPT" && node.getAttribute("type") === "module") ||
        (node.nodeName === "LINK" &&
          ["modulepreload", "stylesheet"].includes(node.getAttribute("rel")))) &&
      (node.nodeName !== "SCRIPT" || Boolean(location.endTag));
    const canonicalPath = path.replace(/-[A-Za-z0-9_]{8}(?=\.(?:m?js|css)$)/, "-BUILDHASH");
    if (asset) {
      const normalizedAttribute =
        attributeValue[1] + attributeValue[2] + canonicalPath + attributeValue[2];
      const start = attributeLocation.startOffset - location.startOffset;
      const end = attributeLocation.endOffset - location.startOffset;
      assets.push(raw.slice(0, start) + normalizedAttribute + raw.slice(end));
    } else nodes.push(raw);
  }
  document.window.close();
  return { assets: assets.sort(), nodes: preserveOrder ? nodes : nodes.sort() };
}

function responseWithoutBundleAssets(html, replacements, preserveOrder = false) {
  return html.replace(
    /(<head\b[^>]*>)[\s\S]*?<\/head>/i,
    (head, open) => open + headParts(head, replacements, preserveOrder).nodes.join("") + "</head>",
  );
}

function approvedInlineRouteHead(html) {
  const prefix =
    /^<div id="root">((?:<script type="application\/ld\+json">[\s\S]*?<\/script>)*)/.exec(html);
  if (!prefix?.[1]) return html;
  const upgraded = approvedViHead("<head>" + prefix[1] + "</head>").slice(6, -7);
  return '<div id="root">' + upgraded + html.slice(prefix[0].length);
}

const frozenNonEnSeedSha256 = "a43c9820bd0f17a0ed45983b74d48020573a1ca958c7f9486141d9f8d496ea7a";

function nonEnSeedIdentity(bytes) {
  const seed = JSON.parse(bytes.toString());
  for (const product of seed.products ?? [])
    for (const field of [
      "nameEn",
      "shortDescriptionEn",
      "descriptionEn",
      "materialEn",
      "formatEn",
      "imageAltEn",
      "seoTitleEn",
      "seoDescriptionEn",
    ])
      delete product[field];
  for (const records of [seed.productTypes, seed.productCategories])
    for (const record of records ?? []) if (record.translations) delete record.translations.en;
  return hash(JSON.stringify(seed));
}

export async function createFixtureManifest({
  artifactDir,
  sourceRoot,
  seedInput,
  approvedPr3 = false,
}) {
  const release = await json(join(artifactDir, "manifest.json"));
  assert.match(release.sourceSha, /^[a-f0-9]{40}$/);
  const packagedSeed = await readFile(join(artifactDir, "backend/content-seed.json"));
  const seed = seedInput ? await readFile(seedInput) : packagedSeed;
  const defaultsOnly = (bytes) => {
    const value = JSON.parse(bytes.toString());
    for (const product of value.products ?? []) {
      for (const key of ["seoTitleEn", "seoDescriptionEn"])
        if (product[key] === "") delete product[key];
    }
    return value;
  };
  let seedCompatibility = seed.equals(packagedSeed) ? "identical" : "empty-product-en-seo-defaults";
  const nonEnSeedSha256 = nonEnSeedIdentity(seed);
  const artifactNonEnSeedSha256 = nonEnSeedIdentity(packagedSeed);
  if (approvedPr3) {
    assert.equal(
      nonEnSeedSha256,
      frozenNonEnSeedSha256,
      "Shared non-EN seed differs from frozen PR3 seed",
    );
    assert.equal(
      artifactNonEnSeedSha256,
      frozenNonEnSeedSha256,
      "Packaged non-EN seed differs from frozen PR3 seed",
    );
    if (!seed.equals(packagedSeed)) seedCompatibility = "pr3-en-only";
  } else {
    assert.deepEqual(
      defaultsOnly(seed),
      defaultsOnly(packagedSeed),
      "Shared seed differs beyond empty EN SEO defaults",
    );
  }
  const media = [];
  async function scan(dir, prefix = "") {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.isDirectory()) await scan(join(dir, entry.name), prefix + entry.name + "/");
      else if (/\.(avif|webp|jpg|png|svg|woff2?)$/.test(entry.name))
        media.push([prefix + entry.name, hash(await readFile(join(dir, entry.name)))]);
    }
  }
  await scan(join(artifactDir, "frontend"));
  return {
    sourceSha: release.sourceSha,
    sourceRoot: resolve(sourceRoot),
    artifact: resolve(artifactDir),
    fixtureIdentity: hash(seed),
    seedSha256: hash(seed),
    artifactSeedSha256: hash(packagedSeed),
    seedInput: resolve(seedInput ?? join(artifactDir, "backend/content-seed.json")),
    seedCompatibility,
    nonEnSeedSha256,
    artifactNonEnSeedSha256,
    mediaIdentity: hash(JSON.stringify(media)),
    mediaFiles: media.length,
    clock: "2026-11-29T12:00:00.000Z",
  };
}

function inside(dir, name) {
  assert.equal(typeof name, "string", "Missing evidence filename");
  const path = resolve(dir, name);
  const part = relative(resolve(dir), path);
  assert(part && !part.startsWith("..") && !isAbsolute(part), "Unsafe evidence filename");
  return path;
}

export function transportTags(html, replacements = {}) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const tags = [];
  for (const node of dom.window.document.head.children) {
    const location = dom.nodeLocation(node);
    if (!location) continue;
    let raw = html.slice(location.startOffset, location.endOffset);
    const parts = headParts(raw, replacements);
    if (parts.assets.length !== 1 || parts.nodes.length) continue;
    const attribute = node.nodeName === "SCRIPT" ? "src" : "href";
    const value = node.getAttribute(attribute);
    if (Object.hasOwn(replacements, value)) {
      const span = location.attrs[attribute];
      const original = html.slice(span.startOffset, span.endOffset);
      const offset = span.startOffset - location.startOffset;
      raw =
        raw.slice(0, offset) +
        original.replace(value, replacements[value]) +
        raw.slice(span.endOffset - location.startOffset);
    }
    tags.push(raw);
  }
  dom.window.close();
  return tags;
}

export async function verifyTransportProducer(producer, artifact, sourceSha) {
  assert.equal(producer.sourceSha, sourceSha, "Transport producer source differs");
  const release = await readFile(join(artifact, "manifest.json"));
  assert.equal(hash(release), producer.releaseSha256, "Transport release manifest differs");
  assert.equal(JSON.parse(release).sourceSha, sourceSha, "Transport release source differs");
  const manifest = await readFile(join(artifact, "frontend/.vite/manifest.json"));
  assert.equal(hash(manifest), producer.viteSha256, "Transport Vite manifest differs");
  const outputs = new Set(
    Object.values(JSON.parse(manifest)).flatMap((entry) => [
      entry.file,
      ...(entry.css ?? []),
      ...(entry.assets ?? []),
    ]),
  );
  assert(Object.keys(producer.files).length, "Empty transport producer");
  for (const [file, expected] of Object.entries(producer.files)) {
    assert(outputs.has(file), "Transport file absent from producer manifest: " + file);
    assert.equal(
      hash(await readFile(inside(join(artifact, "frontend"), file))),
      expected,
      "Transport producer file differs: " + file,
    );
  }
}

export function matchesTransport(
  declaration,
  key,
  field,
  baseline,
  candidate,
  replacements = {},
  candidateReplacements = {},
) {
  const expected = declaration.cases[key]?.[field];
  if (!expected) return false;
  for (const [side, html, mapping] of [
    ["baseline", baseline, replacements],
    ["candidate", candidate, candidateReplacements],
  ]) {
    const actual = transportTags(html, mapping);
    if (!expected[side]?.length || new Set(expected[side]).size !== expected[side].length)
      return false;
    if (JSON.stringify(actual) !== JSON.stringify(expected[side])) return false;
    for (const tag of actual) {
      const path = /(?:href|src)=["'](\/assets\/[^"']+)["']/.exec(tag)?.[1];
      if (!path || !Object.hasOwn(declaration[side].files, path.slice(1))) return false;
    }
  }
  return true;
}

function validate(manifest) {
  assert.equal(manifest.schema, 1);
  if (manifest.localeProvenance) {
    const { routeLocale, ...browserProvenance } = manifest.localeProvenance;
    if (routeLocale !== undefined)
      assert.match(
        routeLocale,
        /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i,
        "Invalid route locale provenance",
      );
    assert.deepEqual(
      browserProvenance,
      { browserLocale: "vi-VN", storedPreference: null, preferenceSource: "fresh-browser-context" },
      "Invalid VI locale provenance",
    );
  }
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
  {
    replacements = {},
    candidateReplacements = {},
    baselineErrorsDir,
    declaredAssetRemovals = [],
    approvedViHead: allowViHead = false,
    approvedPr3 = false,
    pr3Published = false,
    pr3Baseline,
    transportDeclaration,
    homepageContract,
  } = {},
) {
  const [before, after] = await Promise.all(
    [baselineDir, candidateDir].map((dir) => json(join(dir, "manifest.json"))),
  );
  validate(before);
  validate(after);
  if (transportDeclaration) {
    assert(approvedPr3, "Transport declaration requires PR3 mode");
    assert.equal(
      hash(JSON.stringify(transportDeclaration)),
      "49d5b70b8a963cd23c818698943eb0600bfb0a51eee1cc0a84ea24175b17e7bf",
      "Unapproved transport declaration",
    );
    assert.equal(transportDeclaration.schema, 1);
    assert.deepEqual(
      Object.keys(transportDeclaration.cases),
      before.cases.map(({ key }) => key),
      "Transport declaration states differ",
    );
    await verifyTransportProducer(
      transportDeclaration.baseline,
      before.fixture.artifact,
      before.sourceSha,
    );
    await verifyTransportProducer(
      transportDeclaration.candidate,
      after.fixture.artifact,
      after.sourceSha,
    );
  }
  let pr3;
  if (approvedPr3) {
    assert(!allowViHead, "PR2 and PR3 comparison modes cannot be combined");
    pr3 =
      pr3Baseline ??
      (await json(
        new URL("../tests/fixtures/i18n-translations/vi-baseline.json", import.meta.url),
      ));
    assert.equal(pr3.sourceSha, pr3BaselineSha, "PR3 fixture identity changed");
    assert.equal(before.sourceSha, pr3BaselineSha, "PR3 requires pinned merged main");
    assert.equal(before.pauseMarginMs, 1000, "PR3 requires a recorded 1000ms pause margin");
    assert.deepEqual(before.environment, pr3.environment, "Frozen PR3 environment changed");
    assert.deepEqual(
      before.cases.map(({ key }) => key),
      pr3.cases.map(({ key }) => key),
      "Frozen PR3 states changed",
    );
  }
  let homePins;
  if (homepageContract) {
    assert(approvedPr3, "Homepage contract requires frozen PR3 comparison");
    assert.equal(
      hash(JSON.stringify(homepageContract)),
      "5e065263b69e4a2af2dac04c2c66de7ec63c7dd62e9d027e15ea06ba7c553233",
      "Unapproved homepage contract",
    );
    homePins = validateHomeContract(homepageContract, before, after);
    await verifyTransportProducer(
      homepageContract.producer,
      after.fixture.artifact,
      after.sourceSha,
    );
    for (const entry of homepageContract.cases)
      assert.deepEqual(
        entry.original,
        pr3.cases.find(({ key }) => key === entry.key).original,
        "Frozen homepage pins differ",
      );
  }
  if (allowViHead) {
    const frozen = await json(
      new URL("../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url),
    );
    assert.equal(
      before.sourceSha,
      frozen.sourceSha,
      "Approved VI head comparison requires pinned main baseline",
    );
  }
  for (const [manifest, identities] of [
    [before, replacements],
    [after, candidateReplacements],
  ]) {
    for (const [from, to] of Object.entries(identities)) {
      assert(
        /^https?:\/\//.test(from) &&
          typeof to === "string" &&
          /^\/assets\/[\w./-]+\.(?:m?js|css)$/.test(to),
        "Only capture-origin asset identities mapped to unchanged /assets/ paths are allowed",
      );
      const url = new URL(from);
      assert.equal(
        url.origin,
        new URL(manifest.baseUrl).origin,
        "Only capture-origin assets may become root-relative",
      );
      assert.match(url.pathname, /^\/assets\/[\w./-]+\.(?:m?js|css)$/);
      assert.equal(
        url.pathname,
        to,
        "Capture-origin normalization must retain the exact asset path",
      );
      assert.equal(
        from,
        url.origin + to,
        "Capture-origin asset identities must retain the exact URL path",
      );
    }
  }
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
    assert.equal(
      control.pauseMarginMs ?? 100,
      before.pauseMarginMs ?? 100,
      "Error control pause margins differ",
    );
  }
  assert.deepEqual(before.environment, after.environment, "Capture environment/fixture differs");
  assert.equal(
    before.pauseMarginMs ?? 100,
    after.pauseMarginMs ?? 100,
    "Capture pause margins differ",
  );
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
    candidateReplacements,
    declaredAssetRemovals,
    approvedViHead: allowViHead,
    approvedPr3,
    pr3Published,
    homepageContract: homepageContract
      ? { approval: homepageContract.approval, sourceSha: homepageContract.producer.sourceSha }
      : null,
    pauseMarginMs: before.pauseMarginMs ?? 100,
    cases: [],
  };
  for (const entry of before.cases) {
    const other = after.cases.find((candidate) => candidate.key === entry.key);
    assert.deepEqual(entry.viewport, other.viewport, "Viewport differs");
    const differences = [];
    const assetChanges = {};
    const identities = { baseline: {}, candidate: {} };
    let classEquality;
    const pin = pr3?.cases.find(({ key }) => key === entry.key);
    const homePin = homePins?.get(entry.key);
    if (pin) assert.deepEqual(entry.viewport, pin.viewport, "Frozen PR3 viewport changed");
    for (const field of [
      "response",
      "head",
      "dom",
      ...(entry.files.clientHead || other.files.clientHead ? ["clientHead"] : []),
    ]) {
      let [a, b] = await Promise.all(
        [
          [baselineDir, entry],
          [candidateDir, other],
        ].map(([dir, item]) => readFile(inside(dir, item.files[field]), "utf8")),
      );
      identities.baseline[field + "Sha256"] = hash(a);
      identities.candidate[field + "Sha256"] = hash(b);
      if (pin) {
        assert.equal(hash(a), pin.files[field], "Frozen baseline bytes changed: " + field);
        if (field !== "dom")
          b = withoutPublication(b, {
            origin: pr3.origin,
            path: entry.path,
            published: pr3Published,
            eligible: pr3.eligiblePaths.includes(entry.path),
          });
      }
      if (field === "dom") {
        const classes = (html) =>
          [...new JSDOM(html).window.document.querySelectorAll("*")].map((node) =>
            node.getAttribute("class"),
          );
        classEquality = JSON.stringify(classes(a)) === JSON.stringify(classes(b));
      }
      if (field === "head" || field === "clientHead") {
        const oldHead = headParts(a, replacements, Boolean(pin)),
          newHead = headParts(b, candidateReplacements, Boolean(pin));
        assetChanges[field] = {
          baseline: oldHead.assets,
          candidate: newHead.assets,
          added: newHead.assets.filter((tag) => !oldHead.assets.includes(tag)),
          removed: oldHead.assets.filter((tag) => !newHead.assets.includes(tag)),
        };
        if (
          (JSON.stringify(oldHead.nodes) !== JSON.stringify(newHead.nodes) &&
            (!allowViHead ||
              JSON.stringify(headParts(approvedViHead(a), replacements).nodes) !==
                JSON.stringify(newHead.nodes))) ||
          (transportDeclaration &&
            !matchesTransport(
              transportDeclaration,
              entry.key,
              field,
              a,
              b,
              replacements,
              candidateReplacements,
            )) ||
          ((assetChanges[field].removed.some((tag) => !declaredAssetRemovals.includes(tag)) ||
            (pin && assetChanges[field].added.length)) &&
            !(
              transportDeclaration &&
              matchesTransport(
                transportDeclaration,
                entry.key,
                field,
                a,
                b,
                replacements,
                candidateReplacements,
              )
            ))
        )
          differences.push(field);
      } else if (
        field === "response"
          ? responseWithoutBundleAssets(a, replacements, Boolean(pin)) !==
              responseWithoutBundleAssets(b, candidateReplacements, Boolean(pin)) &&
            (!allowViHead ||
              approvedViHead(responseWithoutBundleAssets(a, replacements)) !==
                responseWithoutBundleAssets(b, candidateReplacements))
          : a !== b &&
            !(pin?.enabled && hash(b) === pin.enabled.dom) &&
            !(homePin && hash(b) === homePin.approved.dom) &&
            (!allowViHead || approvedInlineRouteHead(a) !== b)
      )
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
    let selectorVariant;
    if (pin) {
      selectorVariant = (homePin ? homeVariant : caseVariant)(
        homePin ?? pin,
        {
          dom: await readFile(inside(baselineDir, entry.files.dom)),
          geometry: JSON.stringify(entry.geometry),
          pixels: await readFile(inside(baselineDir, entry.files.screenshot)),
        },
        {
          dom: await readFile(inside(candidateDir, other.files.dom)),
          geometry: JSON.stringify(other.geometry),
          pixels: await readFile(inside(candidateDir, other.files.screenshot)),
        },
      );
    }
    if (changedPixels && !["enabled", "controls-a"].includes(selectorVariant))
      differences.push("pixels");
    const geometryEquality = selectorVariant
      ? true
      : entry.geometry && other.geometry
        ? JSON.stringify(entry.geometry) === JSON.stringify(other.geometry)
        : null;
    if (geometryEquality === false) differences.push("geometry");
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
    result.cases.push({
      key: entry.key,
      path: entry.path,
      viewport: entry.viewport,
      state: entry.state,
      identities,
      classEquality,
      geometryEquality,
      requests: { baseline: entry.requests ?? null, candidate: other.requests ?? null },
      changedPixels,
      ...(pin
        ? {
            selectorVariant,
            approvedChangedPixels: selectorVariant === "enabled" ? changedPixels : 0,
          }
        : {}),
      differences,
      knownBaselineErrors,
      assetChanges,
    });
  }
  await mkdir(outDir, { recursive: true });
  await save(join(outDir, "comparison.json"), result);
  await save(join(outDir, "head-assets.json"), {
    rule: "Only bundled /assets/*.js module scripts and modulepreload/stylesheet links are transport assets. Non-asset head nodes remain exact (order-insensitive); head formatting-only whitespace is excluded. Asset additions/removals are retained, not pixel or semantic exemptions.",
    replacements,
    cases: result.cases.map(({ key, assetChanges }) => ({ key, ...assetChanges })),
  });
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

export async function loadFontFixture(manifestPath) {
  const manifest = await json(manifestPath);
  const origin = new URL(manifest.baseUrl).origin;
  const resources = new Map();
  for (const resource of manifest.resources) {
    if (!["font", "stylesheet"].includes(resource.type) || new URL(resource.url).origin === origin)
      continue;
    assert.equal(resource.status, 200, "Font fixture must contain successful resources");
    assert.match(resource.sha256, /^[a-f0-9]{64}$/);
    const body = await readFile(join(dirname(manifestPath), "resources", resource.sha256));
    assert.equal(hash(body), resource.sha256, "Font fixture hash mismatch: " + resource.url);
    resources.set(resource.url, { ...resource, body });
  }
  return {
    resources,
    sha256: hash(
      JSON.stringify([...resources.values()].map(({ url, sha256 }) => [url, sha256]).sort()),
    ),
  };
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

export function captureScreenshot(page, path) {
  return page.screenshot({
    path,
    animations: "allow",
    caret: "initial",
    style: "input, textarea, [contenteditable] { caret-color: transparent !important; }",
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

export function captureRoutePaths(foundation, locale = foundation.defaultLocale) {
  assert(foundation.locales.includes(locale), "Unconfigured capture locale");
  assert.match(locale, /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i, "Invalid capture locale");
  return SEO_ROUTES.map((path) =>
    locale === foundation.defaultLocale ? path : "/" + locale + (path === "/" ? "" : path),
  );
}

export async function capture({
  baseUrl,
  outDir,
  sourceRoot,
  fixtureManifest,
  fontManifest,
  approvedPr3 = false,
  locale,
}) {
  assert(
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname),
    "Capture requires a local isolated server",
  );
  assert(fontManifest, "Capture requires an archived --font-manifest for deterministic fonts");
  const fontFixture = await loadFontFixture(fontManifest);
  await mkdir(outDir, { recursive: true });
  try {
    await stat(join(outDir, "manifest.json"));
    throw new Error("Refusing to overwrite an immutable capture");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const fixture = await json(fixtureManifest);
  const site = await json(join(fixture.artifact, "backend/seo-site.json"));
  const foundation = site.foundationLocales;
  locale ??= foundation.defaultLocale;
  const routes = captureRoutePaths(foundation, locale);
  const defaults = await json(join(sourceRoot, "site/locales", foundation.defaultLocale + ".json"));
  const messages = await json(join(sourceRoot, "site/locales", locale + ".json"));
  const label = (key, args = {}) =>
    Object.entries(args).reduce(
      (text, [name, value]) => text.replaceAll("{" + name + "}", String(value)),
      messages[key]?.trim() || defaults[key],
    );
  const seed = await json(fixture.seedInput);
  const query =
    locale === foundation.defaultLocale
      ? "sổ"
      : (seed.products[0].nameEn || seed.products[0].name).split(/\s+/)[0];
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
    pauseMarginMs: approvedPr3 ? 1000 : 100,
    sourceRoot,
    baseUrl,
    fixture,
    fontFixture: { manifest: resolve(fontManifest), sha256: fontFixture.sha256 },
    localeProvenance: {
      routeLocale: locale,
      browserLocale: "vi-VN",
      storedPreference: null,
      preferenceSource: "fresh-browser-context",
    },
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
    for (const [routeIndex, path] of routes.entries()) {
      const defaultPath = SEO_ROUTES[routeIndex];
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
        const requests = [];
        page.on("request", (request) =>
          requests.push({
            url: request.url(),
            type: request.resourceType(),
            method: request.method(),
          }),
        );
        await context.route("**/*", async (route) => {
          const request = route.request();
          if (
            !["font", "stylesheet"].includes(request.resourceType()) ||
            new URL(request.url()).origin === new URL(baseUrl).origin
          )
            return route.continue();
          try {
            const resource = fontFixture.resources.get(request.url());
            assert(resource, "Missing archived font resource: " + request.url());
            return await route.fulfill({
              status: resource.status,
              contentType: resource.contentType,
              body: resource.body,
            });
          } catch (error) {
            errors.push({ type: "resource", url: request.url(), message: error.message });
            return route.abort();
          }
        });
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
          await page.clock.pauseAt(
            (await page.evaluate(() => Date.now())) + manifest.pauseMarginMs,
          );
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
                geometry: [...document.querySelectorAll("#root, #root *")].map((node) => {
                  const box = node.getBoundingClientRect();
                  return [node.tagName, box.x, box.y, box.width, box.height];
                }),
                virtualNow: Date.now(),
              };
            });
            await Promise.all([
              writeFile(join(outDir, files.response), raw),
              writeFile(join(outDir, files.head), serverHead),
              writeFile(join(outDir, files.clientHead), observed.head),
              writeFile(join(outDir, files.dom), observed.dom),
              writeFile(join(outDir, files.body), observed.body),
              captureScreenshot(page, join(outDir, files.screenshot)),
            ]);
            const screenshot = PNG.sync.read(await readFile(join(outDir, files.screenshot)));
            let selectorReference;
            if (approvedPr3 && sourceSha === pr3BaselineSha) {
              const selector = enabledSelector(observed.dom);
              if (selector) {
                const reference = prefix + ".enabled.png";
                await page.evaluate(({ before, after }) => {
                  const row = [...document.querySelectorAll("#root div")].find(
                    (node) => node.outerHTML === before,
                  );
                  if (!row) throw new Error("Missing exact baseline English row");
                  const template = document.createElement("template");
                  template.innerHTML = after;
                  window.__pr3Row = row;
                  window.__pr3Button = template.content.firstElementChild;
                  const box = row.getBoundingClientRect();
                  window.__pr3Bounds = [box.x, box.y, box.width, box.height];
                  window.__pr3Outside = [...document.querySelectorAll("#root, #root *")]
                    .filter((node) => node !== row && !row.contains(node))
                    .map((node) => {
                      const rect = node.getBoundingClientRect();
                      return [node.tagName, rect.x, rect.y, rect.width, rect.height];
                    });
                  row.replaceWith(window.__pr3Button);
                }, selector);
                const enabled = await page.evaluate(() => ({
                  dom: document.querySelector("#root").outerHTML,
                  bounds: window.__pr3Bounds,
                  originalOutside: window.__pr3Outside,
                  outside: [...document.querySelectorAll("#root, #root *")]
                    .filter(
                      (node) => node !== window.__pr3Button && !window.__pr3Button.contains(node),
                    )
                    .map((node) => {
                      const rect = node.getBoundingClientRect();
                      return [node.tagName, rect.x, rect.y, rect.width, rect.height];
                    }),
                  geometry: [...document.querySelectorAll("#root, #root *")].map((node) => {
                    const box = node.getBoundingClientRect();
                    return [node.tagName, box.x, box.y, box.width, box.height];
                  }),
                }));
                await captureScreenshot(page, join(outDir, reference));
                const image = PNG.sync.read(await readFile(join(outDir, reference)));
                const normalized = enabled.dom.replace(selector.after, selector.before);
                assert.equal(
                  normalized,
                  observed.dom,
                  "Reference changed bytes outside English row",
                );
                await writeFile(join(outDir, prefix + ".enabled.dom.html"), enabled.dom);
                assert.deepEqual(
                  enabled.outside,
                  enabled.originalOutside,
                  "Reference changed outside geometry",
                );
                const [x, y, width, height] = enabled.bounds;
                let outsidePixels = 0;
                for (let py = 0; py < screenshot.height; py++)
                  for (let px = 0; px < screenshot.width; px++) {
                    if (
                      px >= Math.floor(x) &&
                      px < Math.ceil(x + width) &&
                      py >= Math.floor(y) &&
                      py < Math.ceil(y + height)
                    )
                      continue;
                    const offset = (py * screenshot.width + px) * 4;
                    if (
                      image.data
                        .subarray(offset, offset + 4)
                        .compare(screenshot.data.subarray(offset, offset + 4))
                    )
                      outsidePixels++;
                  }
                assert.equal(outsidePixels, 0, "Reference changed pixels outside English row");
                selectorReference = {
                  ...selector,
                  dom: digest(enabled.dom),
                  geometry: digest(JSON.stringify(enabled.geometry)),
                  pixels: digest(await readFile(join(outDir, reference))),
                  screenshot: reference,
                  enabledGeometry: enabled.geometry,
                  bounds: enabled.bounds,
                  outsidePixels,
                };
                assert.equal(image.width, screenshot.width);
                assert.equal(image.height, screenshot.height);
                await page.evaluate(() => {
                  window.__pr3Button.replaceWith(window.__pr3Row);
                  delete window.__pr3Button;
                  delete window.__pr3Row;
                  delete window.__pr3Bounds;
                  delete window.__pr3Outside;
                });
              }
            }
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
              geometry: observed.geometry,
              ...(selectorReference ? { selectorReference } : {}),
              requests: [...requests],
              errors: [...errors],
              responseSha256: hash(raw),
              domSha256: hash(observed.dom),
              pixelCount: screenshot.width * screenshot.height,
            });
            await persist();
          };
          await shot("initial", 0);
          if (approvedPr3 && defaultPath === "/" && device === "desktop") {
            await page.locator('header button[aria-haspopup="listbox"]').click();
            await shot("language", 0);
            await page.locator('header button[aria-haspopup="listbox"]').click();
          }
          if (defaultPath === "/") {
            await page.clock.runFor(5500);
            await shot("carousel-5500", 5500);
            if (device === "mobile")
              await page
                .getByRole("button", { name: label("header.openMenu"), exact: true })
                .click({ force: true });
            else
              await page
                .locator(`header nav a[href="${routes[SEO_ROUTES.indexOf("/products")]}"]`)
                .hover({ force: true });
            await page.clock.runFor(400);
            await shot("menu", 5900);
            if (device === "mobile")
              await page
                .getByRole("button", { name: label("header.closeMenu"), exact: true })
                .click({ force: true });
            else await page.mouse.move(1400, 900);
            await page
              .getByRole("button", { name: label("search.open"), exact: true })
              .click({ force: true });
            await page.getByRole("textbox").fill(query);
            await page.clock.runFor(600);
            await shot("search", 6500);
          }
          if (defaultPath === "/products/bun-bo-hue-notebook") {
            await page
              .getByRole("button", {
                name:
                  device === "mobile"
                    ? label("gallery.fullscreenImage", { number: 1 })
                    : label("gallery.fullscreen"),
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
        "font-manifest",
        "replacements",
        "candidate-replacements",
        "baseline-errors",
        "asset-removals",
        "artifact",
        "seed-input",
        "approved-vi-head",
        "approved-pr3",
        "pr3-publication",
        "locale",
        "transport-declaration",
        "homepage-contract",
      ].map((key) => [key, { type: "string" }]),
    ),
  });
  if (values["pr3-publication"] !== undefined) {
    assert.equal(values["approved-pr3"], "true", "Publication mode requires --approved-pr3 true");
    assert(
      ["withheld", "published"].includes(values["pr3-publication"]),
      "Unknown PR3 publication mode",
    );
  }
  if (command === "fixture") {
    const fixture = await createFixtureManifest({
      artifactDir: resolve(values.artifact),
      sourceRoot: resolve(values["source-root"] ?? "."),
      seedInput: values["seed-input"] ? resolve(values["seed-input"]) : undefined,
      approvedPr3: values["approved-pr3"] === "true",
    });
    await save(resolve(values.out), fixture);
    console.log("I18N_FIXTURE", fixture.sourceSha, fixture.mediaFiles);
  } else if (command === "capture") {
    const result = await capture({
      baseUrl: values["base-url"],
      outDir: resolve(values.out),
      sourceRoot: resolve(values["source-root"] ?? "."),
      fixtureManifest: resolve(values["fixture-manifest"]),
      fontManifest: values["font-manifest"] ? resolve(values["font-manifest"]) : undefined,
      approvedPr3: values["approved-pr3"] === "true",
      locale: values.locale,
    });
    console.log("I18N_CAPTURE", result.status, result.cases.length);
  } else if (command === "compare") {
    const result = await compareCaptures(
      resolve(values.baseline),
      resolve(values.candidate),
      resolve(values.out),
      {
        replacements: values.replacements ? await json(values.replacements) : {},
        candidateReplacements: values["candidate-replacements"]
          ? await json(values["candidate-replacements"])
          : {},
        baselineErrorsDir: values["baseline-errors"],
        declaredAssetRemovals: values["asset-removals"] ? await json(values["asset-removals"]) : [],
        transportDeclaration: values["transport-declaration"]
          ? await json(values["transport-declaration"])
          : undefined,
        homepageContract: values["homepage-contract"]
          ? await json(values["homepage-contract"])
          : undefined,
        approvedViHead: values["approved-vi-head"] === "true",
        approvedPr3: values["approved-pr3"] === "true",
        pr3Published: values["pr3-publication"] === "published",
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
      "Usage: i18n-visual.mjs fixture --artifact DIR --out FILE [--source-root DIR] | capture --base-url URL --out DIR [--source-root DIR] --fixture-manifest FILE --font-manifest FILE | compare --baseline DIR --candidate DIR --out DIR [--replacements FILE] [--candidate-replacements FILE] [--baseline-errors DIR] [--asset-removals FILE] [--homepage-contract FILE] (see docs/i18n-visual.md)",
    );
}
