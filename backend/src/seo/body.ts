import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { Pool } from "mysql2/promise";
import type { Clock } from "../config";
import { createContentPublicService } from "../content/public-service";

export type BodySnapshot = { path: string; reads: Record<string, unknown>; year?: number };
let activeWorkers = 0;

export function renderBodyWorker(snapshot: BodySnapshot, timeout = 1500): Promise<string> {
  const file = join(__dirname, "../body-renderer/entry.mjs");
  if (!existsSync(file)) return Promise.reject(new Error("Body renderer not built"));
  if (activeWorkers >= 2) return Promise.reject(new Error("Body renderer busy"));
  return new Promise((resolve, reject) => {
    const worker = new Worker(file, { workerData: snapshot });
    activeWorkers++;
    let settled = false;
    const finish = (error?: Error, html?: unknown) => {
      if (settled) return;
      settled = true;
      activeWorkers--;
      clearTimeout(timer);
      worker.removeAllListeners();
      void worker.terminate();
      if (error) reject(error);
      else if (typeof html !== "string" || !html.includes("<main") || html.includes("<!--$!-->"))
        reject(new Error("Invalid body"));
      else resolve(html);
    };
    const timer = setTimeout(() => finish(new Error("Body render deadline")), timeout);
    worker.once("message", (html) => finish(undefined, html));
    worker.once("error", (error) => finish(error));
    worker.once("exit", () => finish(new Error("Body renderer exited")));
  });
}

export function injectBody(shell: string, html: string, snapshot: BodySnapshot): string {
  const marker = '<div id="root"></div>';
  if (!shell.includes(marker)) throw new Error("Body root not found");
  const json = JSON.stringify(snapshot).replace(
    /[<>&\u2028\u2029]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return shell.replace(
    marker,
    () =>
      `<div id="root" data-body-prerender="1">${html}</div><script type="application/json" id="body-snapshot">${json}</script>`,
  );
}

export async function renderBody(
  shell: string,
  path: string,
  pool: Pool,
  clock: Clock,
): Promise<string> {
  const service = createContentPublicService(pool, clock);
  const [types, collections, products] = await Promise.all([
    service.listProductTypes(),
    service.listCollections(),
    path.split("?")[0].startsWith("/collections/") ? service.listProducts() : Promise.resolve([]),
  ]);
  const snapshot: BodySnapshot = {
    path,
    year: new Date().getFullYear(),
    reads: {
      "/api/public/product-types": types,
      "/api/public/collections": collections,
      ...(path.split("?")[0].startsWith("/collections/")
        ? { "/api/public/products": products }
        : {}),
    },
  };
  return injectBody(shell, await renderBodyWorker(snapshot), snapshot);
}
