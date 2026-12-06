"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function makeSeoCapabilities(manifest) {
  return {
    version: 1,
    releaseId: manifest.releaseId,
    sourceSha: manifest.sourceSha,
    renderer: "/api/seo/render",
  };
}
function readSeoRelease(dir, manifest) {
  const file = path.join(dir, "frontend/seo-capabilities.json");
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error("Invalid SEO capabilities file");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const capabilities = JSON.parse(fs.readFileSync(file, "utf8"));
  const expected = makeSeoCapabilities(manifest);
  if (
    Object.keys(capabilities).length !== 4 ||
    Object.keys(expected).some((key) => capabilities[key] !== expected[key]) ||
    !/^[a-f0-9]{40}$/.test(capabilities.sourceSha)
  )
    throw new Error("SEO capabilities mismatch");
  for (const name of ["render.js", "routes.js", "model.js"])
    if (!fs.lstatSync(path.join(dir, "backend/dist/seo", name)).isFile())
      throw new Error("Missing compiled SEO renderer");
  const shell = fs.readFileSync(path.join(dir, "frontend/index.html"), "utf8");
  const config = fs.readFileSync(path.join(dir, "backend/seo-site.json"), "utf8");
  const site = JSON.parse(config);
  const { seoOrigin } = require(path.join(dir, "backend/dist/seo/model.js"));
  if (
    seoOrigin(site.origin) !== site.origin ||
    !site.name ||
    !site.staticPages?.["/"] ||
    !site.notFound?.title ||
    !site.messages ||
    !/<head(?:\s|>)/i.test(shell) ||
    !/<div\s+id=["']root["']/.test(shell) ||
    !/<script\b/.test(shell)
  )
    throw new Error("Invalid SEO shell or site snapshot");
  return { capabilities, shell, site, shellSha256: sha256(shell), siteSha256: sha256(config) };
}

function renderSeoRouting(template, release) {
  const markers = [
    "# __SEO_REDIRECTS__",
    "# __SEO_SITEMAPS__",
    "# __SEO_RENDER__",
    "# __SEO_EXCLUSIONS__",
    "# __SEO_FILES__",
  ];
  if (markers.some((marker) => template.split(marker).length !== 2))
    throw new Error("Missing SEO routing placeholders");
  let redirects = "",
    sitemaps = "",
    render = "",
    exclusions = "",
    files = `RewriteCond %{DOCUMENT_ROOT}/_bibi/$1 -f
  RewriteRule ^(.+)$ _bibi/$1 [L]`;
  if (release) {
    const { origin, host } = new URL(release.site.origin);
    const hostPattern =
      host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (new URL(origin).port ? "" : "(?::443)?");
    redirects = `RewriteCond %{REQUEST_URI} !^/(?:api|admin|api-test|node-test|assets|_bibi|\\.well-known)(?:/|$) [NC]
  RewriteCond %{HTTPS} !=on [OR]
  RewriteCond %{HTTP_HOST} !^${hostPattern}$ [NC]
  RewriteCond %{THE_REQUEST} "\\s(?:https?://[^/\\s]+)?(/[^?\\s]*)(?:\\?[^\\s]*)?\\s"
  RewriteRule ^ ${origin}%1 [R=301,L,NE]`;
    sitemaps = `RewriteRule ^sitemap\\.xml$ /api/seo/sitemap.xml [L]
  RewriteRule ^sitemap-([0-9]+)\\.xml$ /api/seo/sitemap-$1.xml [L]`;
    render = `RewriteCond %{REQUEST_METHOD} ^(?:GET|HEAD)$
  RewriteCond %{THE_REQUEST} "\\s(/[^\\s]*)\\s"
  RewriteRule ^ /api/seo/render?path=%1 [B,BNP,L]`;
    exclusions = `RewriteRule ^admin(?:/|$) - [E=BIBI_ADMIN_SHELL:1]
  RewriteRule ^(?:admin|api-test)(?:/|$) _bibi/index.html [L]`;
    files = `RewriteCond %{DOCUMENT_ROOT}/_bibi/$1 -f
  RewriteRule ^((?:(?:catalogue|journal|vendor)/[A-Za-z0-9_./-]+\\.(?:html|css|js|mjs|json|map|txt|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf)|vendor/tinymce-[0-9.]+/(?:license|langs/LICENSE)\\.md|[A-Za-z0-9][A-Za-z0-9._-]*\\.(?:svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|webmanifest)|index\\.html|robots\\.txt|version\\.json|sitemap(?:-[0-9]+)?\\.xml))$ _bibi/$1 [L]`;
  }
  return [redirects, sitemaps, render, exclusions, files].reduce(
    (rules, value, index) =>
      rules.replace(new RegExp(`^([ \\t]*)${markers[index]}\\r?\\n`, "m"), (_line, indent) =>
        value ? indent + value + "\n" : "",
      ),
    template,
  );
}
module.exports = { makeSeoCapabilities, readSeoRelease, renderSeoRouting };
