import { identityBridge } from "../db/identity-bridge";
import { selfMfa, mfaCommand, factorCode } from "./mfa-self";
import { Router, type RequestHandler, type Response } from "express";
import type { Pool } from "mysql2/promise";
import { z } from "zod";
import type { AuthConfig, Clock } from "../config";
import { ApiError } from "../http/errors";
import { requireBrowserOrigin } from "../http/security";
import { validate } from "../http/validation";
import { networkPrefix } from "../http/network";
import { consumeRateLimit } from "./throttle";
import { hashRefresh } from "./tokens";
import type { AuthGrant, AuthService } from "./service";

import { challengeLifetime } from "./password-change";

const challengeCookie = "bibi_password_change";
const cookieName = "bibi_refresh";
export function authRoutes({
  auth,
  config,
  pool,
  clock,
}: {
  auth: AuthService;
  config: AuthConfig;
  pool: Pool;
  clock: Clock;
}): Router {
  const router = Router();
  const cookieOptions = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax" as const,
    path: "/api/auth",
  };
  const browser = requireBrowserOrigin(config);
  const credentials = z
    .object({
      username: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z0-9_.-]+$/),
      otp: factorCode.optional(),
      password: z
        .string()
        .min(1)
        .refine((value) => Buffer.byteLength(value, "utf8") <= 72),
    })
    .strict();
  const grant = (res: Response, value: AuthGrant) => {
    res.cookie(cookieName, value.refreshToken, {
      ...cookieOptions,
      maxAge: 7 * 86400000,
    });
    res.json({
      accessToken: value.accessToken,
      expiresAt: value.expiresAt,
      profile: value.profile,
    });
  };
  const throttle =
    (kind: "login" | "refresh" | "change"): RequestHandler =>
    async (req, res, next) => {
      try {
        const key =
          kind === "login"
            ? String(req.body?.username ?? "")
                .trim()
                .toLowerCase()
            : hashRefresh(
                String(req.cookies?.[kind === "change" ? challengeCookie : cookieName] ?? ""),
              );
        for (const [bucket, limit] of [
          [`${kind}:network:${networkPrefix(req.ip ?? "")}`, kind === "login" ? 30 : 120],
          [`${kind}:identity:${key}`, kind === "change" ? 5 : kind === "login" ? 10 : 30],
        ] as const) {
          const decision = await consumeRateLimit(
            pool,
            bucket,
            { limit, windowMs: 60000 },
            clock.now(),
          );
          if (!decision.allowed) {
            res.setHeader("Retry-After", decision.retryAfterSeconds);
            throw new ApiError(429, "RATE_LIMITED", "Vui lòng thử lại sau");
          }
        }
        next();
      } catch (error) {
        next(error);
      }
    };
  router.post("/login", browser, throttle("login"), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const result = await auth.login(validate(credentials, req.body));
    if ("challengeToken" in result) {
      res.clearCookie(cookieName, cookieOptions);
      res.cookie(challengeCookie, result.challengeToken, {
        ...cookieOptions,
        maxAge: challengeLifetime,
      });
      res.json({ status: result.status });
    } else {
      if (req.cookies?.[challengeCookie]) {
        await auth.discardChallenge(String(req.cookies[challengeCookie]));
        res.clearCookie(challengeCookie, cookieOptions);
      }
      grant(res, result);
    }
  });
  router.get("/password-change-status", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    await auth.checkChallenge(String(req.cookies?.[challengeCookie] ?? ""));
    res.json({ status: "password_change_required" });
  });
  router.post("/change-password", browser, throttle("change"), async (req, res) => {
    const input = validate(
      z
        .object({
          newPassword: z.string().max(256),
          confirmPassword: z.string().max(256),
        })
        .strict()
        .refine((data) => data.newPassword === data.confirmPassword, {
          path: ["confirmPassword"],
          message: "Mật khẩu xác nhận không khớp",
        }),
      req.body,
    );
    await auth.changeRequiredPassword(
      String(req.cookies?.[challengeCookie] ?? ""),
      input.newPassword,
    );
    res
      .clearCookie(challengeCookie, cookieOptions)
      .clearCookie(cookieName, cookieOptions)
      .sendStatus(204);
  });
  router.post("/refresh", browser, throttle("refresh"), async (req, res) => {
    validate(z.object({}).strict(), req.body);
    try {
      grant(res, await auth.refresh(String(req.cookies?.[cookieName] ?? "")));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401)
        res.clearCookie(cookieName, cookieOptions);
      throw error;
    }
  });
  router.post("/logout", browser, async (req, res) => {
    validate(z.object({}).strict(), req.body);
    if (req.cookies?.[challengeCookie]) {
      await auth.discardChallenge(String(req.cookies[challengeCookie]));
      res.clearCookie(challengeCookie, cookieOptions);
    }
    await auth.logout(String(req.cookies?.[cookieName] ?? ""));
    res.clearCookie(cookieName, cookieOptions).sendStatus(204);
  });
  const manageMfa: RequestHandler = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const header = req.get("authorization") ?? "";
    if (!header.startsWith("Bearer "))
      throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
    const actor = await auth.authenticate(header.slice(7));
    // Recovery build preserves existing factors and blocks enrollment changes.
    if (identityBridge && req.method !== "GET")
      throw new ApiError(503, "MFA_MAINTENANCE", "Tạm ngưng thay đổi Authenticator khi bảo trì.");
    const result = await selfMfa(
      pool,
      clock,
      config,
      actor,
      req.method === "GET" ? undefined : validate(mfaCommand, req.body),
    );
    if ("changed" in result) res.clearCookie(cookieName, cookieOptions);
    res.json(identityBridge ? { ...result, available: false } : result);
  };
  router.get("/mfa", manageMfa);
  router.post("/mfa", browser, manageMfa);
  router.get("/profile", async (req, res) => {
    const header = req.get("authorization") ?? "";
    if (!header.startsWith("Bearer "))
      throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
    res.json((await auth.authenticate(header.slice(7))).principal);
  });
  router.post("/revoke", browser, async (req, res) => {
    const command = validate(
      z.object({ all: z.boolean().optional(), userId: z.uuid().optional() }).strict(),
      req.body,
    );
    const header = req.get("authorization") ?? "";
    if (!header.startsWith("Bearer "))
      throw new ApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập lại");
    const actor = await auth.authenticate(header.slice(7));
    await auth.revoke(actor, command);
    if (!command.userId || command.userId === actor.principal.id)
      res.clearCookie(cookieName, cookieOptions);
    res.sendStatus(204);
  });
  return router;
}
