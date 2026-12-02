import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { gzipSync } from "node:zlib";
import ts from "typescript";

const keys = (value) => Object.keys(value).sort().join("\0");

function stringObjects(code) {
  const result = [];
  const serialized = [];
  const file = ts.createSourceFile(
    "bundle.js",
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  function visit(node) {
    if (ts.isStringLiteralLike(node) && node.text.trimStart().startsWith("{")) {
      try {
        const value = JSON.parse(node.text);
        if (value && !Array.isArray(value) && typeof value === "object") serialized.push(value);
      } catch {
        /* Ordinary non-JSON strings are not payloads. */
      }
    }
    if (
      ts.isObjectLiteralExpression(node) &&
      node.properties.length &&
      node.properties.every(
        (property) =>
          ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
          ts.isStringLiteralLike(property.initializer),
      )
    )
      result.push(
        Object.fromEntries(
          node.properties.map((property) => [property.name.text, property.initializer.text]),
        ),
      );
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { literal: result, serialized };
}

async function jsonFiles(directory, prefix = "") {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory())
      result.push(...(await jsonFiles(join(directory, entry.name), name + "/")));
    else if (entry.isFile() && entry.name.endsWith(".json")) result.push(name);
  }
  return result;
}

export async function inspectLocaleBundle(buildDir, { defaultLocale, locales }) {
  const manifest = JSON.parse(await readFile(join(buildDir, ".vite/manifest.json"), "utf8"));
  const entries = Object.keys(manifest).filter((key) => manifest[key].isEntry);
  assert(entries.length, "Missing Vite entry");
  const dictionaries = {};
  const dictionaryNodes = new Map();
  for (const [key, node] of Object.entries(manifest)) {
    const locale = /(?:^|\/)locales\/([^/]+)\.json$/.exec(node.src ?? key)?.[1];
    if (!locale) continue;
    assert(locales.includes(locale), `Unconfigured locale ${locale}`);
    assert(!dictionaries[locale], `Expected one dictionary record for ${locale}`);
    assert(node.isDynamicEntry, `Expected async dictionary ${locale}`);
    assert(node.file.endsWith(".js"), `Expected JS module for ${locale}`);
    dictionaries[locale] = node.file;
    dictionaryNodes.set(key, locale);
  }
  for (const locale of locales) assert(dictionaries[locale], `Missing dictionary ${locale}`);
  assert.equal(
    new Set(Object.values(dictionaries)).size,
    locales.length,
    "Locale files must be distinct",
  );
  const contents = new Map();
  const objects = new Map();
  const serialized = new Map();
  for (const [key, node] of Object.entries(manifest)) {
    assert(
      typeof node.file === "string" &&
        !node.file.includes("\\") &&
        !node.file.includes(":") &&
        !posix.isAbsolute(node.file) &&
        node.file.split("/").every((part) => part && part !== "." && part !== ".."),
      `Unsafe output path: ${node.file}`,
    );
    for (const dependency of [...(node.imports ?? []), ...(node.dynamicImports ?? [])])
      assert(manifest[dependency], `Missing manifest dependency ${dependency}`);
    for (const dependency of node.imports ?? [])
      assert(
        !dictionaryNodes.has(dependency),
        `Static import of dictionary ${dictionaryNodes.get(dependency)} from ${key}`,
      );
    if (!contents.has(node.file)) {
      const data = await readFile(join(buildDir, node.file));
      contents.set(node.file, data);
      if (node.file.endsWith(".js")) {
        const parsed = stringObjects(data.toString());
        objects.set(node.file, parsed.literal);
        serialized.set(node.file, parsed.serialized);
      }
    }
    for (const file of node.css ?? [])
      if (!contents.has(file)) {
        assert(
          !posix.isAbsolute(file) && !file.split("/").includes(".."),
          `Unsafe CSS output path: ${file}`,
        );
        contents.set(file, await readFile(join(buildDir, file)));
      }
  }
  function closure(roots, dynamic = false) {
    const visited = new Set();
    function walk(key) {
      if (visited.has(key)) return;
      visited.add(key);
      for (const child of [
        ...(manifest[key].imports ?? []),
        ...(dynamic ? (manifest[key].dynamicImports ?? []) : []),
      ])
        walk(child);
    }
    roots.forEach(walk);
    return visited;
  }
  const reachable = closure(entries, true);
  for (const [key, locale] of dictionaryNodes)
    assert(reachable.has(key), `Unreachable dictionary ${locale}`);
  const payloads = {};
  for (const locale of locales) {
    const candidates = objects.get(dictionaries[locale]);
    assert.equal(candidates?.length, 1, `Expected one dictionary object for ${locale}`);
    payloads[locale] = candidates[0];
    assert(
      Object.values(payloads[locale]).every((value) => value !== ""),
      `Empty fallback in ${locale}`,
    );
  }
  const shape = keys(payloads[defaultLocale]);
  for (const [file, candidates] of serialized)
    assert(
      !candidates.some((candidate) => keys(candidate) === shape),
      `Duplicate serialized dictionary payload in ${file}`,
    );
  for (const locale of locales)
    assert.equal(keys(payloads[locale]), shape, `Dictionary keys differ for ${locale}`);
  for (const [file, candidates] of objects)
    if (!Object.values(dictionaries).includes(file)) {
      assert(
        !candidates.some((candidate) => keys(candidate) === shape),
        `Duplicate dictionary payload in ${file}`,
      );
    }
  for (const file of await jsonFiles(buildDir)) {
    const raw = JSON.parse(await readFile(join(buildDir, file), "utf8"));
    assert(
      !raw || typeof raw !== "object" || keys(raw) !== shape,
      `Raw dictionary download in ${file}`,
    );
  }
  function measure(roots) {
    const files = [
      ...new Set(
        [...closure(roots)].flatMap((key) => [manifest[key].file, ...(manifest[key].css ?? [])]),
      ),
    ].sort();
    return {
      files,
      bytes: files.reduce((sum, file) => sum + contents.get(file).length, 0),
      gzipBytes: files.reduce((sum, file) => sum + gzipSync(contents.get(file)).length, 0),
    };
  }
  const startup = Object.keys(manifest).filter((key) =>
    /(?:^|\/)src\/router\.tsx$/.test(manifest[key].src ?? key),
  );
  return {
    entries,
    dictionaries,
    entryStatic: measure(entries),
    startupStatic: measure([...entries, ...startup]),
  };
}
