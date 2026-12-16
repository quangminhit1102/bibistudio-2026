import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { prepareSeoBootstrap } from "./seo-bootstrap.mjs";

test("offline bootstrap pins real git bytes and checks all hashes before any installation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "seo-bootstrap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo");
  await mkdir(repo);
  const git = (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git(["init", "--quiet"]);
  for (const file of [
    "ops/seo-routing.cjs",
    "ops/deploy.cjs",
    "ops/content-metadata.cjs",
    "ops/content-lifecycle.cjs",
    "ops/database-lifecycle.cjs",
    "ops/receiver.cjs",
    "ops/passenger/app.cjs",
    "scripts/seo-host-proof.mjs",
    "scripts/runtime.mjs",
    "scripts/seo-bootstrap.mjs",
  ]) {
    await mkdir(join(repo, file, ".."), { recursive: true });
    await writeFile(
      join(repo, file),
      file === "ops/content-metadata.cjs"
        ? await readFile(new URL("../ops/content-metadata.cjs", import.meta.url))
        : "// reviewed fixture\n",
    );
  }
  git([
    "add",
    "ops/seo-routing.cjs",
    "ops/deploy.cjs",
    "ops/content-metadata.cjs",
    "ops/content-lifecycle.cjs",
    "ops/database-lifecycle.cjs",
    "ops/receiver.cjs",
    "ops/passenger/app.cjs",
    "scripts/seo-host-proof.mjs",
    "scripts/runtime.mjs",
    "scripts/seo-bootstrap.mjs",
  ]);
  git([
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-qm",
    "fixture",
  ]);
  const sha = git(["rev-parse", "HEAD"]);
  const output = join(dir, "bundle");
  await assert.rejects(prepareSeoBootstrap({ sha: "HEAD", output, repository: repo }));
  const result = await prepareSeoBootstrap({ sha, output, repository: repo });
  assert.equal(result.files, 12);
  const metadata = await readFile(join(output, "files/ops/content-metadata.cjs"), "utf8");
  assert.match(metadata, /006_blog_en\.sql/);
  assert.match(metadata, /009_erp_foundation\.sql/);
  assert.match(metadata, /migrateTarget: profile === "r0" \? 8 : 9/);
  const hashes = await readFile(join(output, "SHA256SUMS"), "utf8");
  for (const name of git(["ls-tree", "-r", "--name-only", sha, "ops"]).split("\n"))
    assert.ok(hashes.includes("files/" + name));
  assert.equal(
    metadata,
    await readFile(new URL("../ops/content-metadata.cjs", import.meta.url), "utf8"),
  );
  assert.equal(await readFile(join(output, "SOURCE_SHA"), "utf8"), sha + "\n");
  const tools = join(dir, "tools"),
    app = join(dir, "app");
  await mkdir(tools);
  await mkdir(app);
  await writeFile(join(app, "app.cjs"), "// old app\n");
  await writeFile(join(output, "files/ops/deploy.cjs"), "// tampered\n");
  assert.throws(() =>
    execFileSync("sh", [join(output, "bootstrap.sh"), tools, app], { stdio: "pipe" }),
  );
  assert.equal(await readFile(join(app, "app.cjs"), "utf8"), "// old app\n");
  await writeFile(join(output, "files/ops/deploy.cjs"), "// reviewed fixture\n");
  for (const target of ["files/ops/extra.cjs", "files/scripts/extra.mjs"]) {
    await writeFile(join(output, target), "// unreviewed extra\n");
    assert.throws(() =>
      execFileSync("sh", [join(output, "bootstrap.sh"), tools, app], { stdio: "pipe" }),
    );
    assert.deepEqual(await readdir(tools), []);
    await rm(join(output, target));
  }
  await rm(join(output, "files/ops/deploy.cjs"));
  await writeFile(join(dir, "same-bytes.cjs"), "// reviewed fixture\n");
  await symlink(join(dir, "same-bytes.cjs"), join(output, "files/ops/deploy.cjs"));
  assert.throws(() =>
    execFileSync("sh", [join(output, "bootstrap.sh"), tools, app], { stdio: "pipe" }),
  );
  assert.deepEqual(await readdir(tools), []);
  assert.equal(await readFile(join(app, "app.cjs"), "utf8"), "// old app\n");
  await rm(join(output, "files/ops/deploy.cjs"));
  await writeFile(join(output, "files/ops/deploy.cjs"), "// reviewed fixture\n");
  await symlink(tools, join(dir, "linked-tools"));
  await symlink(dir, join(dir, "linked-parent"));
  for (const destination of [join(dir, "linked-tools"), join(dir, "linked-parent", "tools")]) {
    assert.throws(() =>
      execFileSync("sh", [join(output, "bootstrap.sh"), destination, app], { stdio: "pipe" }),
    );
    assert.deepEqual(await readdir(tools), []);
    assert.equal(await readFile(join(app, "app.cjs"), "utf8"), "// old app\n");
  }
  const installed = execFileSync("sh", [join(output, "bootstrap.sh"), tools, app], {
    encoding: "utf8",
  });
  assert.match(installed, new RegExp("BOOTSTRAP_VERIFIED " + sha));
  assert.equal(await readFile(join(app, "app.cjs"), "utf8"), "// reviewed fixture\n");
  await assert.rejects(prepareSeoBootstrap({ sha, output, repository: repo }));
});
