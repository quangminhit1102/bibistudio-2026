import { Router } from "express";
import type { Pool, QueryOptions, QueryResult, QueryValues } from "mysql2/promise";
import { systemClock, type Clock } from "../config";
import { buildSeoHead, type HeadModel, type SeoPage, type SeoSite } from "./model";
import { resolveSeoPage } from "./resolve";
import { renderSeoShell } from "./render";

const reportOnlyPolicy =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; frame-src 'self' https://www.google.com; worker-src 'self' blob:";

function boundedReads(pool: Pool): Pool {
  const bounded = Object.create(pool) as Pool;
  bounded.query = <T extends QueryResult>(sql: string | QueryOptions, values?: QueryValues) =>
    pool.query<T>({ ...(typeof sql === "string" ? { sql } : sql), timeout: 5000 }, values);
  return bounded;
}

function validTransportPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 8192) return false;
  const pathname = value.split(/[?#]/, 1)[0];
  if (
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    Array.from(pathname).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return false;
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

function missingHead(site: SeoSite, path: string): HeadModel {
  const page: SeoPage = {
    kind: "notFound",
    path,
    title: site.notFound.title,
    description: site.notFound.description,
    breadcrumbs: [],
  };
  try {
    return buildSeoHead(site, page);
  } catch {
    return buildSeoHead(site, { ...page, path: "/" });
  }
}

export function seoRoutes({
  pool,
  site,
  shell,
  clock = systemClock,
}: {
  pool?: Pool;
  site: SeoSite;
  shell: string;
  clock?: Clock;
}): Router {
  const router = Router();
  const reads = pool && boundedReads(pool);
  router.all("/render", async (req, res) => {
    res.set({
      "Cache-Control": "no-store",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy-Report-Only": reportOnlyPolicy,
    });
    if (!["GET", "HEAD"].includes(req.method)) {
      res.set("Allow", "GET, HEAD").status(405).json({ error: "Method not allowed" });
      return;
    }
    const path = req.query.path;
    if (!validTransportPath(path)) {
      res.status(400).type("html").send(shell);
      return;
    }
    if (!reads) {
      res.status(200).type("html").send(shell);
      return;
    }
    try {
      const page = await resolveSeoPage(reads, path, site, clock);
      const head = page ? buildSeoHead(site, page) : missingHead(site, path);
      res
        .status(page ? 200 : 404)
        .type("html")
        .send(renderSeoShell(shell, head));
    } catch {
      console.warn("SEO render unavailable");
      res.status(200).type("html").send(shell);
    }
  });
  return router;
}
