import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, rm, chmod } from "node:fs/promises";
import { createServer } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import seo from "../ops/seo-routing.cjs";

test("absent SEO capability renders byte-identical main a6df248 legacy routing", async () => {
  const template = await readFile("ops/frontend.htaccess.template", "utf8");
  const legacy = seo.renderSeoRouting(template, null);
  assert.equal(
    createHash("sha256").update(legacy).digest("hex"),
    "a21327672bb9ea0b25e1f85ea6baf417f35e7fdeed067bf372f6cc9e2fa3c514",
  );
});

test("SEO rewrites preserve raw request target once, exclude existing boundaries, and expose public sitemap parts", async () => {
  const template = await readFile("ops/frontend.htaccess.template", "utf8");
  assert.doesNotMatch(seo.renderSeoRouting(template, null), /api\/seo/);
  const rules = seo.renderSeoRouting(template, { site: { origin: "https://example.test" } });
  assert.match(rules, /https:\/\/example.test%1.*R=301,L,NE/);
  assert.match(rules, /THE_REQUEST/);
  assert.match(rules, /render\?path=%1 \[B,BNP,L\]/);
  assert.match(rules, /sitemap\\\.xml\$ \/api\/seo\/sitemap.xml/);
  assert.match(rules, /sitemap-\(\[0-9\]\+\)\\\.xml\$ \/api\/seo\/sitemap-\$1.xml/);
  assert.ok(rules.indexOf("sitemap\\.xml") < rules.indexOf("DOCUMENT_ROOT"));
  assert.ok(rules.indexOf("^_bibi/") < rules.indexOf("render?path"));
  for (const boundary of ["api", "admin", "api-test", "node-test", "assets", "_bibi", "well-known"])
    assert.ok(rules.includes(boundary));
  assert.throws(() =>
    seo.renderSeoRouting("missing placeholders", { site: { origin: "https://example.test" } }),
  );
});

test(
  "real Apache HTTP/TLS rewrites: encoded target, no canonical loop, static/private/API boundaries and SEO to legacy rollback",
  {
    timeout: 180000,
    skip:
      process.platform !== "linux"
        ? "Loopback-only host-network fixture requires Linux Docker"
        : false,
  },
  async (t) => {
    const execute = promisify(execFile);
    const docker = (args) => execute("docker", args, { timeout: 120000 });
    const dir = await mkdtemp(join(tmpdir(), "seo-apache-"));
    const name = "seo-apache-" + randomUUID();
    let launched = false;
    const upstream = createServer((req, res) => {
      if (req.url.startsWith("/api/seo/sitemap")) {
        res.setHeader("content-type", "application/xml");
        res.end('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>');
        return;
      }
      res.setHeader("content-type", "application/json");
      const target = new URL(req.url, "http://upstream.test").searchParams.get("path");
      if (!req.url.startsWith("/api/seo/render")) res.statusCode = 404;
      const body = JSON.stringify({ target, method: req.method });
      res.end(body);
    });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      if (launched) await docker(["rm", "--force", name]);
      await new Promise((resolve) => upstream.close(resolve));
      await rm(dir, { recursive: true, force: true });
    });
    const reserve = async () => {
      const server = createServer();
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      await new Promise((resolve) => server.close(resolve));
      return port;
    };
    const plainPort = await reserve(),
      tlsPort = await reserve();
    await chmod(dir, 0o755);
    await mkdir(join(dir, "site/_bibi"), { recursive: true });
    await mkdir(join(dir, "site/assets"));
    await mkdir(join(dir, "site/.well-known"));
    await writeFile(join(dir, "site/_bibi/index.html"), "legacy-shell");
    await writeFile(join(dir, "site/_bibi/.htaccess"), await readFile("public/.htaccess"));
    await writeFile(join(dir, "site/assets/old.js"), "old-asset");
    await writeFile(join(dir, "site/.well-known/token"), "challenge");
    for (const file of ["error_log", "x.php", ".user.ini"])
      await writeFile(join(dir, "site", file), "docroot-secret");
    await mkdir(join(dir, "site/_bibi/catalogue"));
    await writeFile(join(dir, "site/_bibi/catalogue/test.webp"), "release-image");
    await mkdir(join(dir, "site/_bibi/vendor/tinymce-8.10.1/langs"), { recursive: true });
    await writeFile(join(dir, "site/_bibi/vendor/tinymce-8.10.1/license.md"), "editor-license");
    await writeFile(
      join(dir, "site/_bibi/vendor/tinymce-8.10.1/langs/LICENSE.md"),
      "language-license",
    );
    await writeFile(join(dir, "site/_bibi/favicon.svg"), "release-icon");
    await writeFile(join(dir, "site/_bibi/robots.txt"), "release-robots");
    await writeFile(join(dir, "site/_bibi/version.json"), "release-version");
    const template = await readFile("ops/frontend.htaccess.template", "utf8");
    await writeFile(
      join(dir, "site/.htaccess"),
      seo.renderSeoRouting(template, { site: { origin: "https://example.test" } }),
    );
    await execute(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=example.test",
      ],
      { timeout: 10000 },
    );
    await chmod(join(dir, "key.pem"), 0o644);
    const conf = `ServerRoot /usr/local/apache2
Listen 127.0.0.1:${plainPort}
Listen 127.0.0.1:${tlsPort}
LoadModule mpm_event_module modules/mod_mpm_event.so
LoadModule authz_core_module modules/mod_authz_core.so
LoadModule unixd_module modules/mod_unixd.so
LoadModule rewrite_module modules/mod_rewrite.so
LoadModule headers_module modules/mod_headers.so
LoadModule proxy_module modules/mod_proxy.so
LoadModule proxy_http_module modules/mod_proxy_http.so
LoadModule ssl_module modules/mod_ssl.so
LoadModule socache_shmcb_module modules/mod_socache_shmcb.so
User daemon
Group daemon
PidFile /tmp/httpd.pid
Mutex pthread default
ErrorLog /proc/self/fd/2
ServerName example.test
DocumentRoot /fixture/site
AllowEncodedSlashes NoDecode
<Directory /fixture/site>
  Require all granted
  AllowOverride All
  Options FollowSymLinks
</Directory>
ProxyPass /api http://127.0.0.1:${upstream.address().port}/api
ProxyPassReverse /api http://127.0.0.1:${upstream.address().port}/api
<VirtualHost 127.0.0.1:${tlsPort}>
  SSLEngine on
  SSLCertificateFile /fixture/cert.pem
  SSLCertificateKeyFile /fixture/key.pem
</VirtualHost>
`;
    await writeFile(join(dir, "httpd.conf"), conf);
    await docker([
      "run",
      "--detach",
      "--pull",
      "missing",
      "--name",
      name,
      "--network",
      "host",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--cap-add",
      "SETUID",
      "--cap-add",
      "SETGID",
      "--tmpfs",
      "/tmp:rw,nosuid,size=16m,mode=1777",
      "--mount",
      `type=bind,source=${dir},target=/fixture,readonly`,
      "httpd@sha256:32e9403360ab2f1047523e72f256527fb9aee68b342abf6ad03f0d629157f3d9",
      "httpd",
      "-DFOREGROUND",
      "-f",
      "/fixture/httpd.conf",
    ]);
    launched = true;
    const request = (path, { tls = true, host = "example.test", method = "GET" } = {}) =>
      new Promise((resolve, reject) => {
        const req = (tls ? httpsRequest : httpRequest)(
          {
            hostname: "127.0.0.1",
            port: tls ? tlsPort : plainPort,
            path,
            method,
            headers: { host },
            rejectUnauthorized: false,
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
          },
        );
        req.on("error", reject);
        req.setTimeout(3000, () => req.destroy(new Error("Apache fixture timeout")));
        req.end();
      });
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        await request("/assets/old.js");
        break;
      } catch (error) {
        if (Date.now() > deadline) {
          const logs = await docker(["logs", name]);
          throw new Error(logs.stderr || String(error));
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    const raw = "/products/a%20b?x=one%26two&next=%252F+z";
    for (const options of [
      { tls: false },
      { tls: false, host: "www.example.test" },
      { host: "www.example.test" },
    ]) {
      const r = await request(raw, options);
      assert.equal(r.status, 301);
      assert.equal(r.headers.location, "https://example.test" + raw);
    }
    for (const path of ["/", raw, "/blog?bad=%zz&x=1%262"]) {
      const r = await request(path);
      assert.equal(r.status, 200, r.body);
      assert.equal(JSON.parse(r.body).target, path);
      assert.equal(r.headers.location, undefined);
    }
    assert.equal((await request("/", { host: "example.test:443" })).status, 200);
    for (const path of [
      "/admin",
      "/admin/",
      "/admin?x=1",
      "/admin/homepage/hero",
      "/%61dmin",
      "/./admin",
      "//admin",
      "/a/../admin",
      "/%61dmin/homepage/hero",
    ]) {
      const response = await request(path);
      assert.equal(response.status, 200, path + ":" + response.body);
      assert.equal(response.headers["x-frame-options"], "SAMEORIGIN", path);
    }
    for (const path of ["/", "/products/admin", "/administrator", "/blog"])
      assert.equal((await request(path)).headers["x-frame-options"], undefined, path);
    for (const path of ["/error_log", "/x.php", "/.user.ini"]) {
      const r = await request(path);
      assert.doesNotMatch(r.body, /docroot-secret/);
      assert.equal(JSON.parse(r.body).target, path);
    }
    for (const [path, body] of [
      ["/index.html", "legacy-shell"],
      ["/vendor/tinymce-8.10.1/license.md", "editor-license"],
      ["/vendor/tinymce-8.10.1/langs/LICENSE.md", "language-license"],
      ["/catalogue/test.webp", "release-image"],
      ["/favicon.svg", "release-icon"],
      ["/robots.txt", "release-robots"],
      ["/version.json", "release-version"],
    ])
      assert.equal((await request(path)).body, body);
    for (const path of ["/%zz", "/%2e%2e/%2e%2e/etc/passwd"])
      assert.ok([400, 403, 404].includes((await request(path)).status));
    for (const path of ["/sitemap.xml", "/sitemap-1.xml"]) {
      const r = await request(path);
      assert.equal(r.status, 200);
      assert.match(r.headers["content-type"], /xml/);
      assert.match(r.body, /<urlset/);
    }
    assert.equal((await request("/", { method: "HEAD" })).body, "");
    const post = await request("/api/missing", { method: "POST" });
    assert.equal(post.status, 404);
    assert.match(post.headers["content-type"], /json/);
    assert.equal(JSON.parse(post.body).method, "POST");
    for (const [path, body] of [
      ["/admin/login", "legacy-shell"],
      ["/api-test", "legacy-shell"],
      ["/_bibi/index.html", "legacy-shell"],
      ["/assets/old.js", "old-asset"],
      ["/.well-known/token", "challenge"],
    ]) {
      const r = await request(path, { tls: false, host: "www.example.test" });
      assert.equal(r.status, 200, path + ":" + r.body);
      assert.equal(r.body, body);
    }
    const node = await request("/node-test");
    assert.equal(node.status, 404);
    assert.doesNotMatch(node.body, /target/);
    await writeFile(join(dir, "site/.htaccess"), seo.renderSeoRouting(template, null));
    assert.equal((await request(raw)).body, "legacy-shell");
    for (const path of ["/error_log", "/x.php", "/.user.ini"])
      assert.equal((await request(path)).body, "legacy-shell");
    await writeFile(
      join(dir, "site/.htaccess"),
      seo.renderSeoRouting(template, { site: { origin: "https://example.test" } }),
    );
    assert.equal(JSON.parse((await request(raw)).body).target, raw);
    assert.equal((await request("/assets/old.js")).body, "old-asset");
    console.log(
      "SEO_APACHE_OK: loopback HTTP/TLS, encoded raw target, sitemap routes, API POST, exclusions, SEO/legacy/SEO switch; not Passenger proof",
    );
  },
);

test("capability absence is legacy; malformed, mismatched and incomplete SEO releases fail closed", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "seo-capabilities-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = { sourceSha: "a".repeat(40), releaseId: "a".repeat(40) + "-1" };
  assert.equal(seo.readSeoRelease(dir, manifest), null);
  await mkdir(join(dir, "frontend"));
  await writeFile(join(dir, "frontend/seo-capabilities.json"), "bad");
  assert.throws(() => seo.readSeoRelease(dir, manifest));
  const cap = seo.makeSeoCapabilities(manifest);
  for (const invalid of [
    { ...cap, version: 2 },
    { ...cap, sourceSha: "b".repeat(40) },
    { ...cap, releaseId: "wrong" },
    { ...cap, renderer: "/other" },
  ]) {
    await writeFile(join(dir, "frontend/seo-capabilities.json"), JSON.stringify(invalid));
    assert.throws(() => seo.readSeoRelease(dir, manifest));
  }
  await writeFile(join(dir, "frontend/seo-capabilities.json"), JSON.stringify(cap));
  assert.throws(() => seo.readSeoRelease(dir, manifest));
  await mkdir(join(dir, "backend/dist/seo"), { recursive: true });
  for (const name of ["render.js", "routes.js"])
    await writeFile(join(dir, "backend/dist/seo", name), "module.exports={};");
  await writeFile(
    join(dir, "backend/dist/seo/model.js"),
    'exports.seoOrigin = value => { if(value!=="https://example.test") throw Error("Invalid SEO origin"); return value; };',
  );
  const site = {
    origin: "https://example.test",
    name: "Example",
    staticPages: { "/": { title: "Home" } },
    notFound: { title: "Missing" },
    messages: {},
  };
  await writeFile(join(dir, "backend/seo-site.json"), JSON.stringify(site));
  await writeFile(
    join(dir, "frontend/index.html"),
    '<html><head></head><body><div id="root"></div><script src="/a.js"></script></body></html>',
  );
  const loaded = seo.readSeoRelease(dir, manifest);
  assert.equal(loaded.site.origin, site.origin);
  assert.match(loaded.shellSha256, /^[a-f0-9]{64}$/);
  assert.match(loaded.siteSha256, /^[a-f0-9]{64}$/);
  await rm(join(dir, "backend/dist/seo/render.js"));
  assert.throws(() => seo.readSeoRelease(dir, manifest));
});
