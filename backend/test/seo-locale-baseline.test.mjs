import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApp } from "../dist/app.js";
import { migrateContent } from "../dist/content/schema.js";
import { seedContent } from "../dist/content/seed.js";
import { createAuthFixture } from "./helpers/auth.mjs";
import { serve } from "./helpers/http.mjs";
import { assertViIdentity } from "../../tests/fixtures/i18n-seo/head-delta.mjs";

const baseline = JSON.parse(
  readFileSync(new URL("../../tests/fixtures/i18n-seo/vi-baseline.json", import.meta.url), "utf8"),
);

test("merged-main VI raw HTTP baseline: both transports, GET/HEAD, healthy isolated DB", async (t) => {
  const f = await createAuthFixture(t, { visitorHistory: false });
  await migrateContent(f.pool, new URL("../content-migrations/", import.meta.url).pathname);
  await seedContent(f.pool, baseline.seed);
  for (const table of ["products", "posts"]) {
    await f.pool.query(`UPDATE ${table} SET created_at=?,updated_at=?`, [
      baseline.provenance.sqlTime,
      baseline.provenance.sqlTime,
    ]);
  }
  f.clock.set(new Date(baseline.provenance.clock));
  const base = await serve(
    t,
    createApp(
      { releaseId: "baseline-probe", sourceSha: baseline.sourceSha },
      {
        db: f.pool,
        clock: f.clock,
        seo: { shell: baseline.shell, site: baseline.site },
      },
    ),
  );
  let responses = 0;
  for (const entry of baseline.cases) {
    for (const path of [entry.path, "/api/seo/render?path=" + encodeURIComponent(entry.path)]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(base + path, { method, redirect: "manual" });
        assert.equal(response.status, entry.status, `${method} ${path}`);
        const body = await response.text();
        if (method === "HEAD") assert.equal(body, "");
        else assertViIdentity(entry.response, body, { alternates: entry.approvedAlternates });
        responses++;
      }
    }
  }
  console.log(
    `PR2_VI_BASELINE_OK ${baseline.cases.length} paths; ${responses} GET/HEAD responses; both transports`,
  );
  let prefixedMisses = 0;
  for (const path of [
    "/unknown",
    "/products/missing",
    "/collections/missing",
    "/blog/missing",
    "/admin",
    "/about/x",
  ]) {
    for (const transport of [
      "/en" + path,
      "/api/seo/render?path=" + encodeURIComponent("/en" + path),
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(base + transport, { method, redirect: "manual" });
        assert.equal(response.status, 404, `${method} ${transport}`);
        await response.text();
        prefixedMisses++;
      }
    }
  }
  console.log(
    `PR2_PREFIXED_MISS_OK ${prefixedMisses} real GET/HEAD 404 responses; both transports`,
  );
});
