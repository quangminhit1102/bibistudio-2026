import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import express from "../../../backend/node_modules/express/index.js";
import { createRuntime } from "../../../backend/dist/runtime.js";
import { createApp } from "../../../backend/dist/app.js";
import { assertTestDatabaseTarget } from "../../../scripts/test-database.mjs";

export async function startSeoArtifactServer({ artifactDir, dbEnv, port = 0 }) {
  assertTestDatabaseTarget({ host: dbEnv.DB_HOST, database: dbEnv.DB_NAME });
  const frontend = resolve(artifactDir, "frontend");
  const shell = await readFile(join(frontend, "index.html"), "utf8");
  const site = JSON.parse(await readFile(join(artifactDir, "backend/seo-site.json"), "utf8"));
  const runtime = createRuntime(dbEnv);
  const app = express();
  app.disable("x-powered-by");
  const server = createServer(app);
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    runtime.appOptions.config.allowedOrigins = [baseUrl];
    const api = createApp(
      { releaseId: "seo-browser", sourceSha: "built-fixture" },
      {
        ...runtime.appOptions,
        seo: { shell, site },
      },
    );
    app.use((req, res, next) =>
      req.path.startsWith("/api/") || /^\/sitemap(?:-[0-9]+)?\.xml$/.test(req.path)
        ? api(req, res, next)
        : next(),
    );
    app.use(express.static(frontend, { index: false }));
    app.use((req, res, next) => {
      if (!["GET", "HEAD"].includes(req.method) || /\.[a-z0-9]+$/i.test(req.path)) {
        res.sendStatus(404);
        return;
      }
      req.url = "/api/seo/render?path=" + encodeURIComponent(req.originalUrl);
      api(req, res, next);
    });
    let closing;
    return {
      baseUrl,
      close() {
        return (closing ??= (async () => {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
          await runtime.close();
        })());
      },
    };
  } catch (error) {
    server.closeAllConnections();
    server.close();
    await runtime.close();
    throw error;
  }
}
