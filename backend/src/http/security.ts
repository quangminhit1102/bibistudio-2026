import { randomUUID } from "node:crypto";
import express, { type Express, type RequestHandler } from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { ApiError } from "./errors";

export interface SecurityConfig {
  allowedOrigins: string[];
  trustProxy: false | string[];
}
export function installSecurity(app: Express, config: SecurityConfig): void {
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(helmet());
  app.use((_req, res, next) => {
    res.locals.requestId = randomUUID();
    res.setHeader("X-Request-Id", res.locals.requestId);
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use((req, res, next) => {
    const origin = req.get("origin");
    res.vary("Origin");
    if (origin && config.allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Bibi-Request, If-Match",
      );
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      if (req.method === "OPTIONS") {
        res.sendStatus(204);
        return;
      }
    }
    next();
  });
  const json = express.json({
    limit: "16kb",
    strict: true,
    verify(req, res, bytes) {
      if (req.method === "POST" && req.url?.split("?")[0] === "/api/analytics/collect")
        (res as express.Response).locals.analyticsRawBody = Buffer.from(bytes);
    },
  });
  app.use((req, res, next) => {
    if (req.method === "POST" && /^\/api\/erp\/excel-jobs\/?$/i.test(req.path)) return next();
    // Large envelopes are bounded and parsed only after authentication/preflight.
    if (
      (req.method === "POST" &&
        /^\/api\/erp\/sheet-import\/(?:(?:customers|items|sales)\/(?:preview|commit)|prices\/preview)\/?$/i.test(
          req.path,
        )) ||
      (req.method === "PUT" &&
        /^\/api\/(?:profile|accounts\/[a-f0-9-]{36})\/avatar\/?$/i.test(req.path)) ||
      (req.method === "POST" &&
        /^\/api\/(?:media|customers\/import|erp\/prices)\/?$/i.test(req.path)) ||
      (req.method === "POST" &&
        /^\/api\/erp\/customers(?:\/preview|\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/(?:activate|deactivate|delete|restore))?\/?$/i.test(
          req.path,
        )) ||
      (req.method === "PATCH" &&
        /^\/api\/erp\/customers\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i.test(
          req.path,
        )) ||
      (req.method === "POST" &&
        /^\/api\/erp\/sales-orders(?:\/(?:preview|quotes))?\/?$/i.test(req.path)) ||
      (req.method === "POST" &&
        /^\/api\/erp\/stock-(?:receipts|adjustments)\/?$/i.test(req.path)) ||
      (req.method === "POST" && /^\/api\/posts\/?$/i.test(req.path)) ||
      (req.method === "PUT" && /^\/api\/posts\/[^/]+\/?$/i.test(req.path)) ||
      (req.method === "POST" &&
        /^\/api\/hero-slides(?:\/bulk|\/[^/]+\/(?:duplicate|archive|restore))?\/?$/i.test(
          req.path,
        )) ||
      (req.method === "PUT" && /^\/api\/hero-slides\/[^/]+\/?$/i.test(req.path))
    )
      return next();
    json(req, res, next);
  });
  app.use(cookieParser());
}
export function requireBrowserOrigin(config: SecurityConfig): RequestHandler {
  return (req, _res, next) => {
    requireBrowserHeaders(config)(req, _res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      if (!req.is("application/json")) {
        next(new ApiError(415, "JSON_REQUIRED", "Yêu cầu dữ liệu JSON"));
        return;
      }
      next();
    });
  };
}
export function requireBrowserHeaders(config: SecurityConfig): RequestHandler {
  return (req, _res, next) => {
    if (
      !req.get("origin") ||
      !config.allowedOrigins.includes(req.get("origin")!) ||
      req.get("X-Bibi-Request") !== "1"
    )
      next(new ApiError(403, "ORIGIN_REJECTED", "Yêu cầu không được phép"));
    else next();
  };
}
