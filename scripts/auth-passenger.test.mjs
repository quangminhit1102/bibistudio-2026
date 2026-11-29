import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import path from "node:path";
import { createHash } from "node:crypto";
for (const [environment, enabled] of [
  ["staging", false],
  ["staging", true],
  ["production", false],
  ["production", true],
  [undefined, true],
])
  test(`Passenger ${environment} pins ${enabled ? "SEO" : "legacy"} options, loads fixed private runtime and drains pools`, async () => {
    const code = await readFile("ops/passenger/app.cjs", "utf8");
    const root = path.resolve("passenger-fixture");
    const current = path.join(root, "releases", "auth-release");
    let pointer = current,
      httpHandler;
    const pinned = {
      shell: "release A shell",
      site: { origin: "https://example.test" },
      shellSha256: "a".repeat(64),
      siteSha256: "b".repeat(64),
    };
    let runtime = 0,
      closed = 0,
      listened = 0;
    const events = {};
    const deps = {
      [path.resolve(root, "../tools/seo-routing.cjs")]: {
        readSeoRelease: (dir) => {
          assert.equal(dir, current);
          return enabled ? pinned : null;
        },
      },
      "node:path": path,
      "node:crypto": { createHash },
      "node:fs": {
        realpathSync: () => pointer,
        readFileSync: (file) => {
          if (file === path.join(root, "config.json") && environment === undefined)
            throw Object.assign(new Error("missing config"), { code: "ENOENT" });
          return JSON.stringify({
            ...(file === path.join(root, "config.json") ? { environment } : {}),
            schemaVersion: 2,
            database: {},
            releaseId: "release",
            sourceSha: "sha",
          });
        },
      },
      "node:http": {
        createServer: (handler) => {
          httpHandler = handler;
          return {
            listen: () => {
              listened++;
            },
            close: (fn) => fn(),
          };
        },
      },
      [path.join(current, "backend/dist/app.js")]: {
        createApp: (release, options) => {
          assert.equal(release.releaseId, "release");
          assert.equal(release.db, undefined);
          assert.equal(options.db, "test-pool");
          assert.equal(options.seo?.shell, enabled ? pinned.shell : undefined);
          assert.equal(options.seo?.site, enabled ? pinned.site : undefined);
          return () => {};
        },
      },
      [path.join(current, "backend/dist/db/private-env.js")]: {
        readPrivateEnvironment: (file) => {
          assert.equal(file, path.join(root, "private/runtime.env"));
          return { DB_PASSWORD: "test-only", NODE_ENV: "development" };
        },
      },
      [path.join(current, "backend/dist/runtime.js")]: {
        createRuntime: (env) => {
          assert.equal(env.DB_PASSWORD, "test-only");
          assert.equal(env.NODE_ENV, "production");
          assert.equal(env.AMBIENT_SECRET, undefined);
          runtime++;
          return {
            appOptions: { db: "test-pool" },
            close: async () => {
              closed++;
            },
          };
        },
      },
    };
    vm.runInNewContext(code, {
      URL,
      __dirname: path.join(root, "app"),
      require: (name) => {
        if (!(name in deps)) throw new Error("unexpected module " + name);
        return deps[name];
      },
      process: {
        env: { AMBIENT_SECRET: "never-inherit" },
        once: (name, fn) => {
          events[name] = fn;
        },
        exit: () => {},
      },
    });
    assert.equal(runtime, 1);
    assert.equal(listened, 1);
    pointer = path.join(root, "releases", "different-release");
    const headers = {};
    const target = "/__seo-proof-missing/a%20b?x=a%26b";
    httpHandler(
      { url: "/api/seo/render?path=" + encodeURIComponent(target) },
      { setHeader: (key, value) => (headers[key] = value) },
    );
    const diagnostic = enabled && environment === "staging";
    assert.equal(headers["X-Bibi-SEO-Release"], enabled ? "release" : undefined);
    assert.equal(headers["X-Bibi-SEO-Shell"], diagnostic ? pinned.shellSha256 : undefined);
    assert.equal(
      headers["X-Bibi-SEO-Target-SHA256"],
      diagnostic ? createHash("sha256").update(target).digest("hex") : undefined,
    );
    const publicHeaders = {};
    httpHandler(
      { url: "/api/version" },
      { setHeader: (key, value) => (publicHeaders[key] = value) },
    );
    assert.equal(publicHeaders["X-Bibi-SEO-Release"], undefined);
    await events.SIGTERM();
    await events.SIGINT();
    assert.equal(closed, 1);
  });

test("baseline Passenger serves 503 without requiring SEO tools", async () => {
  let handler;
  vm.runInNewContext(await readFile("ops/passenger/app.cjs", "utf8"), {
    __dirname: path.resolve("baseline/app"),
    require: (name) => {
      if (name === "node:path") return path;
      if (name === "node:fs")
        return {
          realpathSync: () => "/baseline",
          readFileSync: () => JSON.stringify({ isBaseline: true }),
        };
      if (name === "node:http")
        return {
          createServer: (fn) => {
            handler = fn;
            return { listen() {} };
          },
        };
      throw new Error("baseline must not load " + name);
    },
  });
  let status, body;
  handler(
    {},
    {
      writeHead: (code) => {
        status = code;
      },
      end: (value) => {
        body = value;
      },
    },
  );
  assert.equal(status, 503);
  assert.match(body, /API not active/);
});

test("malformed SEO capabilities abort Passenger before creating runtime or listening", async () => {
  const code = await readFile("ops/passenger/app.cjs", "utf8");
  assert.throws(
    () =>
      vm.runInNewContext(code, {
        __dirname: path.resolve("fixture/app"),
        require: (name) => {
          if (name === "node:path") return path;
          if (name === "node:fs")
            return {
              realpathSync: () => "/release",
              readFileSync: () => JSON.stringify({ releaseId: "bad" }),
            };
          if (name === "node:http")
            return {
              createServer: () => {
                throw Error("must not listen");
              },
            };
          if (name.endsWith("seo-routing.cjs"))
            return {
              readSeoRelease: () => {
                throw Error("SEO capabilities mismatch");
              },
            };
          throw Error("unexpected module");
        },
      }),
    /SEO capabilities mismatch/,
  );
});
