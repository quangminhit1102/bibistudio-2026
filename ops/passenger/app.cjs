"use strict";
const path = require("node:path");
const fs = require("node:fs");
const current = fs.realpathSync(path.resolve(__dirname, "../current"));
const manifest = JSON.parse(fs.readFileSync(path.join(current, "manifest.json"), "utf8"));
const { readSeoRelease } = require(path.resolve(__dirname, "../../tools/seo-routing.cjs"));
const http = require("node:http");
if (manifest.isBaseline) {
  http
    .createServer((_req, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end('{"error":"API not active in baseline release"}');
    })
    .listen();
} else {
  const seo = readSeoRelease(current, manifest);
  const started = new Date().toISOString();
  const { createApp } = require(path.join(current, "backend/dist/app.js"));
  let runtime;
  if (manifest.database) {
    const { readPrivateEnvironment } = require(
      path.join(current, "backend/dist/db/private-env.js"),
    );
    const { createRuntime } = require(path.join(current, "backend/dist/runtime.js"));
    const env = readPrivateEnvironment(path.resolve(__dirname, "../private/runtime.env"));
    runtime = createRuntime({ ...env, NODE_ENV: "production" });
  }
  const app = createApp(
    {
      releaseId: manifest.releaseId,
      sourceSha: manifest.sourceSha,
      schemaVersion: manifest.schemaVersion,
    },
    { ...runtime?.appOptions, ...(seo ? { seo: { shell: seo.shell, site: seo.site } } : {}) },
  );
  const server = http.createServer((req, res) => {
    if (seo && req.url.startsWith("/api/seo/")) {
      res.setHeader("X-Bibi-SEO-Release", manifest.releaseId);
      res.setHeader("X-Bibi-SEO-Shell", seo.shellSha256);
      res.setHeader("X-Bibi-SEO-Site", seo.siteSha256);
      res.setHeader("X-Bibi-SEO-Started", started);
    }
    app(req, res);
  });
  server.listen();
  let closing;
  const close = () =>
    (closing ??= new Promise((resolve) => {
      server.close(() => Promise.resolve(runtime?.close()).then(resolve));
    }));
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}
