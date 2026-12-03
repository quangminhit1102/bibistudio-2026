import { Router } from "express";
import type { Pool, QueryOptions, QueryResult, QueryValues } from "mysql2/promise";
import { systemClock, type Clock } from "../config";
import { buildSeoHead, type HeadModel, type SeoPage, type SeoSite } from "./model";
import { resolveSeoPage, seoSiteForLocale } from "./resolve";
import { decideSeoLocale } from "./locale-policy";
import { resolveFoundationPath, withFoundationNoindex } from "./foundation-locale";
import { renderSeoShell } from "./render";
import { buildSitemapFiles, createSitemapCache, iterateSitemapEntries } from "./sitemap";

const reportOnlyPolicy =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; frame-src 'self' https://www.google.com; worker-src 'self' blob:";

const requestBudgetMs = 2000;

function sitemapFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (message === "Invalid SEO origin" || code === "ERR_INVALID_URL") return "origin";
  if (/^Sitemap .*limit exceeded$/.test(message)) return "limit";
  if (message === "Sitemap cursor did not advance") return "cursor";
  if (message === "Invalid sitemap XML text") return "xml";
  if (message === "SEO deadline") return "deadline";
  if (message === "SEO database unavailable" || typeof code === "string") return "db";
  return "unknown";
}

function boundedReads(pool: Pool, deadline: number, signal: AbortSignal): Pool {
  // Public-service reads are query-only; other pool operations fail closed.
  const bounded = {} as Pool;
  bounded.query = <T extends QueryResult>(sql: string | QueryOptions, values?: QueryValues) => {
    const remaining = Math.ceil(deadline - performance.now());
    if (signal.aborted || remaining <= 0) return Promise.reject(new Error("SEO deadline"));
    return pool.query<T>(
      { ...(typeof sql === "string" ? { sql } : sql), timeout: remaining },
      values,
    );
  };
  return bounded;
}

async function withinDeadline<T>(pool: Pool, work: (reads: Pool) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const reads = boundedReads(pool, performance.now() + requestBudgetMs, controller.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(reads),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("SEO deadline"));
        }, requestBudgetMs);
      }),
    ]);
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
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

function missingHead(site: SeoSite, path: string, locale?: string): HeadModel {
  const page: SeoPage = {
    kind: "notFound",
    path,
    title: /^\/blog\/[^/]+\/?$/.test(path.split(/[?#]/, 1)[0])
      ? site.messages["blog.notFoundMetaTitle"]
      : site.notFound.title,
    description: site.notFound.description,
    breadcrumbs: [],
  };
  const build = (page: SeoPage) =>
    buildSeoHead(site, page, locale ? decideSeoLocale(site, page, locale) : undefined);
  try {
    return build(page);
  } catch {
    return build({ ...page, path: "/" });
  }
}

export function seoRoutes({
  pool,
  site,
  shell,
  clock = systemClock,
  releaseId,
  originalUri = false,
}: {
  pool?: Pool;
  site: SeoSite;
  shell: string;
  clock?: Clock;
  releaseId?: string;
  originalUri?: boolean;
}): Router {
  const router = Router();
  router.use((req, res, next) => {
    if (
      originalUri &&
      /^\/(?:api|admin|api-test|node-test|assets|_bibi|\.well-known)(?:\/|\?|$)/i.test(
        req.originalUrl,
      )
    ) {
      next("router");
      return;
    }
    if (releaseId) res.set("X-Bibi-SEO-Release", releaseId);
    next();
  });
  const sitemap = createSitemapCache(async () => {
    try {
      if (!pool) throw new Error("SEO database unavailable");
      return await withinDeadline(pool, (reads) =>
        buildSitemapFiles(iterateSitemapEntries(reads, site, clock), site),
      );
    } catch (error) {
      console.warn("SEO sitemap unavailable", sitemapFailureReason(error));
      throw error;
    }
  }, clock);
  router.all(
    originalUri ? /^\/sitemap(?:-([0-9]+))?\.xml$/ : ["/sitemap.xml", "/sitemap-:part.xml"],
    async (req, res) => {
      res.set({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      });
      if (!["GET", "HEAD"].includes(req.method)) {
        res.set("Allow", "GET, HEAD").status(405).json({ error: "Method not allowed" });
        return;
      }
      const part = originalUri ? req.params[0] : req.params.part;
      if (
        part !== undefined &&
        (typeof part !== "string" ||
          !/^[1-9]\d*$/.test(part) ||
          !Number.isSafeInteger(Number(part)))
      ) {
        res.sendStatus(404);
        return;
      }
      try {
        const files = await sitemap();
        const document = part === undefined ? files.root : files.parts[Number(part) - 1];
        if (document === undefined) {
          res.sendStatus(404);
          return;
        }
        const remaining = Math.max(0, Math.floor((files.expiresAt - +clock.now()) / 1000));
        res
          .set("Cache-Control", `public, max-age=${remaining}`)
          .type("application/xml")
          .send(document);
      } catch {
        res.status(503).type("text").send("Sitemap unavailable");
      }
    },
  );
  router.all(originalUri ? /.*/ : "/render", async (req, res) => {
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
    const path = originalUri ? req.originalUrl : req.query.path;
    if (!validTransportPath(path)) {
      res.status(400).type("html").send(shell);
      return;
    }
    const foundation = site.foundationLocales
      ? resolveFoundationPath(path, site.foundationLocales)
      : { path, prefixed: false, locale: site.locale };
    const effectivePath = foundation?.path ?? path;
    const prefix =
      site.foundationLocales &&
      resolveFoundationPath(
        path.split(/[?#]/, 1)[0].split("/", 2).join("/"),
        site.foundationLocales,
      );
    const prefixed = foundation?.prefixed ?? (prefix?.prefixed || false);
    const modern = Boolean(
      site.localePublication &&
      (site.foundationLocales?.locales ?? [site.locale]).every(
        (locale) => site.localeVariants?.[locale],
      ),
    );
    const locale =
      foundation?.locale ??
      (prefix && prefix.locale) ??
      site.foundationLocales?.defaultLocale ??
      site.locale;
    if (prefixed) res.set("X-Robots-Tag", "noindex, follow");
    const selected = modern ? seoSiteForLocale(site, locale) : site;
    const fallback = () => {
      if (!prefixed) {
        res.status(200).type("html").send(shell);
        return;
      }
      try {
        const head = modern
          ? missingHead(selected, effectivePath, locale)
          : withFoundationNoindex(missingHead(site, effectivePath), true);
        if (modern)
          res.set("X-Robots-Tag", head.meta.find((meta) => meta.name === "robots")!.content);
        res.status(200).type("html").send(renderSeoShell(shell, head));
      } catch {
        res.status(503).type("html").send(shell);
      }
    };
    if (!pool && (foundation || !prefixed)) {
      fallback();
      return;
    }
    let page: SeoPage | null;
    try {
      if (!foundation) page = null;
      else {
        page = await withinDeadline(pool!, (reads) =>
          resolveSeoPage(reads, effectivePath, site, clock, modern ? locale : undefined),
        );
      }
    } catch {
      console.warn("SEO render unavailable", "db");
      fallback();
      return;
    }
    try {
      const head = modern
        ? page
          ? buildSeoHead(
              seoSiteForLocale(site, locale, page.kind),
              page,
              decideSeoLocale(site, page, locale),
            )
          : missingHead(selected, effectivePath, locale)
        : withFoundationNoindex(
            page ? buildSeoHead(site, page) : missingHead(site, effectivePath),
            prefixed,
          );
      const robots = head.meta.find((meta) => meta.name === "robots")?.content;
      if (modern && prefixed && robots) res.set("X-Robots-Tag", robots);
      else if (modern) res.removeHeader("X-Robots-Tag");
      res
        .status(page ? 200 : 404)
        .type("html")
        .send(renderSeoShell(shell, head));
    } catch {
      console.warn("SEO render unavailable", "shell");
      fallback();
    }
  });
  return router;
}
