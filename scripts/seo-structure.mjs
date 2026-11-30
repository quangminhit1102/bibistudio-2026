import { JSDOM } from "jsdom";
import ts from "typescript";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SEO_ROUTES, assertSourceIdentity, assertMediaIdentity } from "./seo-evidence.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const appPath = (path) =>
  /^(?:src\/|site\/|public\/|backend\/(?:src\/|.*migrations\/|package)|ops\/|vite[^/]*\.|(?:tsconfig|tailwind|postcss)[^/]*\.|package(?:-lock)?\.json$|index\.html$|scripts\/(?:build|site-html|seo-site|generate-content-seed)\.mjs$)/.test(
    path,
  );

export function assertCleanAppTree(status) {
  const dirty = status
    .split(status.includes("\0") ? "\0" : "\n")
    .filter(Boolean)
    .filter((line) =>
      (/^[ MARCUD?!]{2} /.test(line) ? line.slice(3) : line).split(" -> ").some(appPath),
    );
  if (dirty.length) throw new Error("Uncommitted application changes: " + dirty.join("; "));
}

function allowed(node) {
  const tag = node.tagName;
  if (tag === "TITLE") return true;
  if (tag === "SCRIPT") return node.getAttribute("type")?.toLowerCase() === "application/ld+json";
  if (tag === "LINK") return node.getAttribute("rel") === "canonical";
  if (tag !== "META" || node.hasAttribute("http-equiv")) return false;
  const key = node.getAttribute("name") ?? node.getAttribute("property") ?? "";
  return (
    ["description", "robots", "author"].includes(key) || /^(?:og|twitter):[a-z0-9:_-]+$/.test(key)
  );
}

function signature(node) {
  return {
    tag: node.tagName.toLowerCase(),
    attributes: Object.fromEntries(
      [...node.attributes]
        .filter(
          (a) => !a.name.startsWith("data-ssr") && !(a.name === "data-seo" && a.value === "ssr"),
        )
        .map((a) => [a.name, a.value])
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    text: node.textContent,
  };
}

function isJavaScript(node) {
  if (node.tagName === "SCRIPT") return !allowed(node);
  if (node.tagName !== "LINK") return false;
  const rel = node.rel.toLowerCase().split(/\s+/);
  return (
    rel.includes("modulepreload") ||
    (rel.includes("preload") && node.getAttribute("as")?.toLowerCase() === "script")
  );
}

export function compareChunkMembership(before, after, manifests) {
  const resolveChunks = (html, manifest) =>
    inspectHtml(html).javascript.map((node) => {
      const url = node.attributes.src ?? node.attributes.href;
      if (!url) return { kind: "inline", name: hash(node.text), inline: true };
      const parsed = new URL(url, "http://localhost");
      if (parsed.origin !== "http://localhost") throw Error("External Vite chunk: " + url);
      const path = parsed.pathname.slice(1);
      const entries = Object.entries(manifest).filter(([, entry]) => entry.file === path);
      if (entries.length !== 1 || !(entries[0][1].src ?? entries[0][1].name))
        throw Error("Unresolved Vite chunk: " + url);
      const [manifestKey, entry] = entries[0];
      return {
        kind: node.tag === "script" ? "script" : node.attributes.rel,
        name: entry.src ?? entry.name,
        manifestKey,
        file: entry.file,
      };
    });
  const chunks = [resolveChunks(before, manifests[0]), resolveChunks(after, manifests[1])];
  const difference = (a, b) => {
    const remaining = [...b];
    return a.filter((entry) => {
      const index = remaining.findIndex(
        (other) => other.kind === entry.kind && other.name === entry.name,
      );
      if (index < 0) return true;
      remaining.splice(index, 1);
      return false;
    });
  };
  const explanations = {
    "modulepreload:seo": {
      source: "src/lib/seo.ts",
      reason:
        "Legacy shared SEO builders removed/replaced by shared head-model adapters, now bundled into the existing content-adapter chunk in the entry's eager graph rather than a separate SEO preload.",
    },
    "modulepreload:content-seo": {
      source: "src/lib/content-seo.ts",
      reason:
        "Unchanged resolveSeo helper is now eagerly consumed by src/lib/seo.ts and bundled into the existing content-adapter chunk rather than a separate shared preload; its compiled body is present there.",
    },
  };
  const removed = difference(chunks[0], chunks[1]).map((chunk) => ({
    ...chunk,
    explanation: explanations[chunk.kind + ":" + chunk.name] ?? null,
  }));
  const added = difference(chunks[1], chunks[0]).map((chunk) => ({ ...chunk, explanation: null }));
  return {
    status: [...removed, ...added].every((chunk) => chunk.explanation) ? "PASS" : "FAIL",
    added,
    removed,
    order: chunks.map((list) => list.map(({ kind, name }) => ({ kind, name }))),
    chunks,
  };
}

export function inspectHtml(html) {
  const dom = new JSDOM(html, { includeNodeLocations: true, runScripts: "outside-only" });
  try {
    const doc = dom.window.document,
      body = dom.nodeLocation(doc.body),
      head = dom.nodeLocation(doc.head);
    if (!body?.startTag || !body.endTag) throw new Error("Explicit body boundaries required");
    if (!head?.startTag || !head.endTag) throw new Error("Explicit head boundaries required");
    const all = [...doc.head.children];
    const scriptsNonBlocking =
      [...doc.querySelectorAll("script")]
        .filter((node) => !allowed(node))
        .every(
          (node) =>
            !node.getAttribute("blocking")?.toLowerCase().split(/\s+/).includes("render") &&
            (node.getAttribute("type")?.toLowerCase() === "module" ||
              (node.hasAttribute("src") &&
                (node.hasAttribute("async") || node.hasAttribute("defer")))),
        ) &&
      all
        .filter(isJavaScript)
        .every(
          (node) => !node.getAttribute("blocking")?.toLowerCase().split(/\s+/).includes("render"),
        );
    const javascript = all.filter(isJavaScript);
    const retained = all.filter((node) => !allowed(node) && !isJavaScript(node));
    const render = retained.filter(
      (node) =>
        ["SCRIPT", "STYLE"].includes(node.tagName) ||
        (node.tagName === "LINK" &&
          node.rel
            .toLowerCase()
            .split(/\s+/)
            .some((rel) => ["stylesheet", "preload", "modulepreload"].includes(rel))) ||
        (node.tagName === "META" &&
          ["viewport", "theme-color"].includes((node.getAttribute("name") ?? "").toLowerCase())),
    );
    return {
      body: html.slice(body.startOffset, body.endOffset),
      exterior: [
        html.slice(0, head.startTag.startOffset),
        html.slice(head.startTag.startOffset, head.startTag.endOffset),
        html.slice(head.endTag.startOffset, head.endTag.endOffset),
        html.slice(head.endTag.endOffset, body.startTag.startOffset),
        html.slice(body.endTag.endOffset),
      ],
      headBytes: Buffer.byteLength(
        html.slice(dom.nodeLocation(doc.head).startOffset, dom.nodeLocation(doc.head).endOffset),
      ),
      retained: retained.map(signature),
      render: render.map(signature),
      javascript: javascript.map(signature),
      scriptsNonBlocking,
    };
  } finally {
    dom.window.close();
  }
}

export function compareHtml(before, after) {
  const a = inspectHtml(before),
    b = inspectHtml(after);
  const bodyIdentical = a.body === b.body,
    renderHeadIdentical = JSON.stringify(a.render) === JSON.stringify(b.render),
    onlyApprovedHeadDifferences = JSON.stringify(a.retained) === JSON.stringify(b.retained),
    exteriorIdentical = JSON.stringify(a.exterior) === JSON.stringify(b.exterior);
  return {
    status:
      bodyIdentical &&
      renderHeadIdentical &&
      onlyApprovedHeadDifferences &&
      exteriorIdentical &&
      a.scriptsNonBlocking &&
      b.scriptsNonBlocking
        ? "PASS"
        : "FAIL",
    bodyIdentical,
    renderHeadIdentical,
    onlyApprovedHeadDifferences,
    exteriorIdentical,
    exteriorSha256: [hash(JSON.stringify(a.exterior)), hash(JSON.stringify(b.exterior))],
    scriptsNonBlocking: [a.scriptsNonBlocking, b.scriptsNonBlocking],
    bodySha256: [hash(a.body), hash(b.body)],
    headBytes: [a.headBytes, b.headBytes],
    render: [a.render, b.render],
    retained: [a.retained, b.retained],
  };
}

export async function buildInventory(frontend) {
  const css = {},
    js = {};
  async function visit(dir, prefix = "") {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + e.name;
      if (e.isDirectory()) await visit(join(dir, e.name), name + "/");
      else if (/\.(css|js)$/.test(name))
        (name.endsWith(".css") ? css : js)[name] = hash(await readFile(join(dir, e.name)));
    }
  }
  await visit(frontend);
  return { css, js };
}

export function routeRuntime(source, file = "route.tsx") {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const transformed = ts.transform(sf, [
    (context) => (root) =>
      ts.visitNode(root, function visit(node) {
        if (
          ts.isObjectLiteralExpression(node) &&
          ts.isCallExpression(node.parent) &&
          /create(?:File|Root)Route/.test(node.parent.expression.getText(sf))
        )
          return ts.factory.updateObjectLiteralExpression(
            node,
            node.properties.filter(
              (p) => !(ts.isPropertyAssignment(p) && p.name.getText(sf) === "head"),
            ),
          );
        return ts.visitEachChild(node, visit, context);
      }),
  ]);
  try {
    const root = transformed.transformed[0],
      used = new Set(),
      counts = new Map();
    function collect(node) {
      if (ts.isImportDeclaration(node)) return;
      if (
        ts.isIdentifier(node) &&
        !(ts.isPropertyAssignment(node.parent) && node.parent.name === node) &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
        !(ts.isJsxAttribute(node.parent) && node.parent.name === node)
      ) {
        used.add(node.text);
        counts.set(node.text, (counts.get(node.text) ?? 0) + 1);
      }
      ts.forEachChild(node, collect);
    }
    collect(root);
    const metadataOnly = (node) =>
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.length === 1 &&
      node.declarationList.declarations.every(
        (d) =>
          ts.isIdentifier(d.name) &&
          counts.get(d.name.text) === 1 &&
          d.initializer &&
          ts.isCallExpression(d.initializer) &&
          d.initializer.expression.getText(sf) === "t" &&
          d.initializer.arguments.length === 1 &&
          ts.isStringLiteral(d.initializer.arguments[0]) &&
          /\.(?:metaTitle|metaDescription)$/.test(d.initializer.arguments[0].text),
      );
    const statements = root.statements
      .filter((node) => !metadataOnly(node))
      .map((node) => {
        if (!ts.isImportDeclaration(node) || !node.importClause) return node;
        const clause = node.importClause,
          name = clause.name && used.has(clause.name.text) ? clause.name : undefined;
        let bindings = clause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          const elements = bindings.elements.filter((e) => used.has(e.name.text));
          bindings = elements.length
            ? ts.factory.updateNamedImports(bindings, elements)
            : undefined;
        } else if (bindings && !used.has(bindings.name.text)) bindings = undefined;
        if (!name && !bindings) return undefined;
        return ts.factory.updateImportDeclaration(
          node,
          node.modifiers,
          ts.factory.updateImportClause(clause, clause.isTypeOnly, name, bindings),
          node.moduleSpecifier,
          node.attributes,
        );
      })
      .filter(Boolean);
    return ts.transpileModule(
      ts
        .createPrinter({ removeComments: true })
        .printFile(ts.factory.updateSourceFile(root, statements)),
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.Preserve,
        },
      },
    ).outputText;
  } finally {
    transformed.dispose();
  }
}

export function compareMainHandoff(before, after) {
  const parse = (source) =>
    ts.createSourceFile("main.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const a = parse(before),
    b = parse(after);
  const imports = b.statements.filter(
    (node) =>
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "./lib/seo-handoff",
  );
  const calls = b.statements.filter(
    (node) =>
      ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "removeServerSeoTags",
  );
  const clause = imports[0]?.importClause,
    bindings = clause?.namedBindings;
  const importValid =
    imports.length === 1 &&
    !clause?.isTypeOnly &&
    !clause?.name &&
    bindings &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length === 1 &&
    !bindings.elements[0].propertyName &&
    !bindings.elements[0].isTypeOnly &&
    bindings.elements[0].name.text === "removeServerSeoTags";
  const call = calls[0]?.expression;
  const callValid =
    calls.length === 1 &&
    call.arguments.length === 1 &&
    ts.isIdentifier(call.arguments[0]) &&
    call.arguments[0].text === "document";
  const containsCreateRoot = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "createRoot"
    )
      return true;
    return ts.forEachChild(node, containsCreateRoot) ?? false;
  };
  const rootIndex = b.statements.findIndex(containsCreateRoot);
  const positionValid = rootIndex > 0 && b.statements[rootIndex - 1] === calls[0];
  const printer = ts.createPrinter({ removeComments: true });
  const stripped = ts.factory.updateSourceFile(
    b,
    b.statements.filter((node) => !imports.includes(node) && !calls.includes(node)),
  );
  const nonHandoffRuntimeIdentical = printer.printFile(a) === printer.printFile(stripped);
  return {
    status:
      !a.parseDiagnostics.length &&
      !b.parseDiagnostics.length &&
      importValid &&
      callValid &&
      positionValid &&
      nonHandoffRuntimeIdentical
        ? "PASS"
        : "FAIL",
    nonHandoffRuntimeIdentical,
    positionValid,
    sourceSha256: [hash(before), hash(after)],
  };
}

export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({
    args,
    options: Object.fromEntries(
      [
        "baseline-url",
        "candidate-url",
        "baseline-sha",
        "candidate-sha",
        "baseline-artifact",
        "candidate-artifact",
        "output",
      ].map((key) => [key, { type: "string" }]),
    ),
  });
  const status = execFileSync("git", ["status", "--porcelain=v1", "-z"], { encoding: "utf8" });
  assertCleanAppTree(status);
  const urls = [v["baseline-url"], v["candidate-url"]];
  for (const url of urls) if (new URL(url).hostname !== "127.0.0.1") throw Error("Loopback only");
  const sources = await Promise.all(
    urls.map(async (url) => (await fetch(url + "/__seo-evidence.json")).json()),
  );
  assertSourceIdentity(sources, {
    baselineSha: v["baseline-sha"],
    candidateSha: v["candidate-sha"],
  });
  assertMediaIdentity(sources[0].media, sources[1].media);
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const changedSinceArtifact = execFileSync(
    "git",
    ["diff", "--name-only", v["candidate-sha"], head],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(appPath);
  if (changedSinceArtifact.length)
    throw Error(
      "Branch application differs from candidate artifact: " + changedSinceArtifact.join(","),
    );
  const cases = [];
  const manifests = await Promise.all(
    [v["baseline-artifact"], v["candidate-artifact"]].map(async (dir) =>
      JSON.parse(await readFile(join(dir, "frontend/.vite/manifest.json"), "utf8")),
    ),
  );
  const template = await readFile(join(v["candidate-artifact"], "frontend/index.html"), "utf8");
  for (const path of SEO_ROUTES) {
    const html = await Promise.all(
      urls.map(async (origin) => {
        const r = await fetch(origin + path);
        if (r.status !== 200) throw Error("Unexpected HTML status " + path);
        return r.text();
      }),
    );
    const comparison = compareHtml(...html),
      chunks = compareChunkMembership(...html, manifests);
    cases.push({
      path,
      ...comparison,
      status: comparison.status === "PASS" && chunks.status === "PASS" ? "PASS" : "FAIL",
      chunks,
      candidateShellPreserved: compareHtml(template, html[1]).status === "PASS",
      htmlSha256: html.map(hash),
    });
  }
  const inventories = await Promise.all(
    [v["baseline-artifact"], v["candidate-artifact"]].map((dir) =>
      buildInventory(join(dir, "frontend")),
    ),
  );
  const cssIdentical =
    JSON.stringify(Object.entries(inventories[0].css).sort()) ===
    JSON.stringify(Object.entries(inventories[1].css).sort());
  const changes = execFileSync(
    "git",
    ["diff", "--name-only", v["baseline-sha"], v["candidate-sha"], "--", "src", "site", "public"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  const outsideSourceBoundary = changes.filter(
    (path) =>
      !path.startsWith("src/lib/seo") && path !== "src/main.tsx" && !path.startsWith("src/routes/"),
  );
  const source = (sha, path) => {
    try {
      return execFileSync("git", ["show", sha + ":" + path], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
  };
  const routeRuntimeChecks = changes
    .filter((path) => path.startsWith("src/routes/"))
    .map((path) => {
      const a = source(v["baseline-sha"], path),
        b = source(v["candidate-sha"], path);
      return {
        path,
        nonHeadRuntimeIdentical:
          a !== null && b !== null && routeRuntime(a, path) === routeRuntime(b, path),
      };
    });
  const mainSourceAudit = compareMainHandoff(
    source(v["baseline-sha"], "src/main.tsx") ?? "",
    source(v["candidate-sha"], "src/main.tsx") ?? "",
  );
  const outsideRuntimeChanges = outsideSourceBoundary
    .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
    .filter((path) => {
      const a = source(v["baseline-sha"], path),
        b = source(v["candidate-sha"], path);
      return (
        a === null ||
        b === null ||
        ts.transpileModule(a, { compilerOptions: { jsx: ts.JsxEmit.Preserve } }).outputText !==
          ts.transpileModule(b, { compilerOptions: { jsx: ts.JsxEmit.Preserve } }).outputText
      );
    });
  const evidence = {
    status:
      cases.every((c) => c.status === "PASS" && c.candidateShellPreserved) &&
      cssIdentical &&
      mainSourceAudit.status === "PASS" &&
      outsideRuntimeChanges.every((path) =>
        ["src/features/admin/content/rich-content.ts", "src/lib/content-html.ts"].includes(path),
      ) &&
      routeRuntimeChecks.every((c) => c.nonHeadRuntimeIdentical)
        ? "PASS"
        : "FAIL",
    literalComparison: false,
    policy:
      "Ruled pre-JS gate: exact body/CSS/inline style/fonts/non-JS preloads/viewport/theme; scripts nonblocking; Vite-named JS membership changes require explicit SEO explanations. Task6 inert parsing permitted.",
    head,
    sourcePins: sources,
    viteManifests: await Promise.all(
      [v["baseline-artifact"], v["candidate-artifact"]].map(async (dir) => ({
        file: join(dir, "frontend/.vite/manifest.json"),
        sha256: hash(await readFile(join(dir, "frontend/.vite/manifest.json"))),
      })),
    ),
    harness: {
      file: fileURLToPath(import.meta.url),
      sha256: hash(await readFile(fileURLToPath(import.meta.url))),
    },
    dirtyAppCheck: "PASS",
    cases,
    cssIdentical,
    inventories,
    changedSourceFiles: changes,
    outsideSourceBoundary,
    outsideRuntimeChanges,
    routeRuntimeChecks,
    mainSourceAudit,
    note: "JS chunk bytes/URLs/order are reported, not render-head failures. Unresolved or unexplained membership changes fail; source audit rejects runtime changes outside SEO/head/handoff and the two Task6 helpers.",
  };
  await writeFile(resolve(v.output), JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    "SEO_STRUCTURE",
    evidence.status,
    JSON.stringify({
      cases: cases.map((c) => [c.path, c.status, c.bodyIdentical, c.renderHeadIdentical]),
      cssIdentical,
      outsideSourceBoundary,
      harness: evidence.harness,
    }),
  );
  return evidence.status === "PASS" ? 0 : 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
