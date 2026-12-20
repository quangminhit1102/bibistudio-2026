import { expect, test } from "vitest";
import { createAdminHttp } from "../../src/lib/admin-http";

import { profile, grant, json, immediateLock } from "./helpers/http-client";

test("login, boot refresh/profile and protected calls keep tokens in memory and use credentials include", async () => {
  const calls: { path: string; options: RequestInit }[] = [];
  const before = {
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
    cookie: document.cookie,
  };
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input, options = {}) => {
      const path = new URL(String(input)).pathname;
      calls.push({ path, options });
      return json(
        path === "/api/auth/profile"
          ? profile
          : path === "/api/accounts"
            ? { items: [] }
            : grant("memory-secret-token"),
      );
    },
  });
  expect(await client.restore()).toEqual(profile);
  expect(calls.map((call) => call.path)).toEqual(["/api/auth/refresh", "/api/auth/profile"]);
  await client.request("/api/accounts");
  expect(new Headers(calls.at(-1)!.options.headers).get("Authorization")).toBe(
    "Bearer memory-secret-token",
  );
  expect(calls.every((call) => call.options.credentials === "include")).toBe(true);
  expect({
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
    cookie: document.cookie,
  }).toEqual(before);
  expect(calls.every((call) => !call.path.includes("memory-secret-token"))).toBe(true);
  client.dispose();
});

test("403 does not refresh and external destinations cannot receive Bearer tokens", async () => {
  let refreshes = 0;
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("login")) return json(grant("only-memory"));
      if (path.endsWith("refresh")) refreshes++;
      return json({ error: { code: "FORBIDDEN", message: "Không có quyền" } }, 403);
    },
  });
  await client.login({ username: "user01", password: "test-only" });
  await expect(client.request("/api/accounts")).rejects.toMatchObject({ status: 403 });
  await expect(client.request("https://evil.example/api/accounts")).rejects.toThrow();
  expect(refreshes).toBe(0);
});

test("without Web Locks restore returns login and access expiry requires a fresh login", async () => {
  let now = 0;
  let refreshes = 0;
  let unauthorized = 0;
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: null,
    clock: () => now,
    onUnauthorized: () => {
      unauthorized++;
    },
    fetch: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("refresh")) refreshes++;
      return json({ ...grant("memory"), expiresAt: new Date(900000).toISOString() });
    },
  });
  expect(await client.restore()).toBeNull();
  await client.login({ username: "user01", password: "test-only" });
  now = 900001;
  await expect(client.request("/api/accounts")).rejects.toMatchObject({ status: 401 });
  expect(refreshes).toBe(0);
  expect(unauthorized).toBe(1);
});
test("malformed API JSON produces a safe error without echoing response contents", async () => {
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async () =>
      new Response('{"private":"response-secret",broken}', {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
  });
  await expect(client.login({ username: "user01", password: "test-only" })).rejects.toMatchObject({
    code: "INVALID_RESPONSE",
    message: "Phản hồi API không hợp lệ",
  });
});

test.each([true, false])(
  "preflight refresh runs but only normal Website calls replay a 401: opt out %s",
  async (optOut) => {
    const calls: string[] = [];
    let expired = 0;
    const client = createAdminHttp({
      origin: "http://localhost",
      refreshLock: immediateLock,
      onUnauthorized: () => expired++,
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        calls.push(path);
        if (path.endsWith("/login"))
          return json({ ...grant("old"), expiresAt: "2000-01-01T00:00:00Z" });
        if (path.endsWith("/refresh")) return json(grant("fresh"));
        return calls.filter((p) => p === path).length === 1 ? json({}, 401) : json({ ok: true });
      },
    });
    await client.login({ username: "test", password: "" });
    const url = optOut ? "/api/erp/customers" : "/api/accounts";
    if (optOut) {
      await expect(client.request(url, { retryOnUnauthorized: false })).rejects.toMatchObject({
        status: 401,
      });
      expect(expired).toBe(1);
      await expect(client.request(url)).rejects.toMatchObject({ status: 401 });
      expect(calls).toEqual(["/api/auth/login", "/api/auth/refresh", url]);
    } else {
      await expect(client.request(url)).resolves.toEqual({ ok: true });
      expect(expired).toBe(0);
      expect(calls).toEqual([
        "/api/auth/login",
        "/api/auth/refresh",
        url,
        "/api/auth/refresh",
        url,
      ]);
    }
  },
);
test("late opted-out 401 cannot expire a replacement session", async () => {
  let expired = 0;
  const pending = Promise.withResolvers<Response>();
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    onUnauthorized: () => expired++,
    fetch: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/login")) return json(grant("logged-in"));
      if (path.endsWith("/availability")) return pending.promise;
      return json({ ok: true });
    },
  });
  await client.login({ username: "test", password: "" });
  const old = client.request("/api/erp/availability", { retryOnUnauthorized: false });
  await client.login({ username: "next", password: "" });
  pending.resolve(json({}, 401));
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  expect(expired).toBe(0);
  await expect(client.request("/api/accounts")).resolves.toEqual({ ok: true });
});
