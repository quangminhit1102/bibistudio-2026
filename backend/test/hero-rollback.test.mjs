import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, unlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { pngImage } from "./helpers/avatar-images.mjs";
import { createAuthFixture } from "./helpers/auth.mjs";
import current from "../dist/content/schema.js";
import seed from "../dist/content/seed.js";
import metadata from "../../ops/content-metadata.cjs";
import lifecycle from "../../ops/content-lifecycle.cjs";

const run = promisify(execFile),
  root = resolve(import.meta.dirname, "../..");
for (const [key, ref] of [
  ["BIBI_ROLLBACK_BACKEND", "bd45a06664f15ce07cabb1e5e39777568e547371"],
  ["BIBI_HERO_PR30_BACKEND", "721a6ec"],
]) {
  test(
    `actual ${ref.slice(0, 7)} preserves seven-ledger hero/006 data on rollback`,
    {
      timeout: 120000,
      skip:
        !process.env[key] &&
        process.env.BIBI_REQUIRE_HERO_ROLLBACK !== "1" &&
        `Set ${key} to its actual built backend`,
    },
    async (t) => {
      assert(
        process.env[key] && isAbsolute(process.env[key]),
        `${key} is mandatory for dedicated hero rollback`,
      );
      const backend = resolve(process.env[key]);
      assert.equal(
        (await run("git", ["rev-parse", "--is-shallow-repository"], { cwd: root })).stdout.trim(),
        "false",
      );
      const sha = (await run("git", ["rev-parse", ref + "^{commit}"], { cwd: root })).stdout.trim();
      const files = (
        await run(
          "git",
          [
            "ls-tree",
            "-r",
            "--name-only",
            sha,
            "backend/src",
            "backend/content-migrations",
            "backend/package.json",
            "backend/package-lock.json",
            "backend/tsconfig.json",
            "backend/tsconfig.build.json",
            "backend/content-seed.json",
            "backend/content-translations.en.json",
          ],
          { cwd: root },
        )
      ).stdout
        .trim()
        .split("\n");
      for (const file of files)
        assert.equal(
          await readFile(resolve(backend, "..", file), "utf8"),
          (await run("git", ["show", `${sha}:${file}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 }))
            .stdout,
          `Old source differs: ${file}`,
        );
      await run(
        process.execPath,
        [
          join(backend, "node_modules/typescript/bin/tsc"),
          "-p",
          join(backend, "tsconfig.build.json"),
        ],
        { cwd: backend },
      );
      const load = async (file) =>
        (await import(pathToFileURL(join(backend, "dist/content", file)))).default;
      const [old, oldSeed, oldPublic, oldAdmin] = await Promise.all(
        ["schema.js", "seed.js", "public-service.js", "service.js"].map(load),
      );
      const f = await createAuthFixture(t, { visitorHistory: false, content: true });
      const data = JSON.parse(await readFile(join(root, "backend/content-seed.json"), "utf8"));
      await seed.seedContentWithReport(
        f.pool,
        data,
        JSON.parse(await readFile(join(root, "backend/content-translations.en.json"), "utf8")),
      );
      const [[post]] = await f.pool.query("SELECT * FROM posts ORDER BY slug LIMIT 1");
      const { englishSourceSha } = await import("../dist/content/english-data.js");
      await seed.seedContentWithReport(f.pool, data, {
        schema: 1,
        products: [],
        categories: [],
        posts: [
          {
            slug: post.slug,
            sourceSha256: englishSourceSha(
              "post",
              ["title", "excerpt", "content", "seo_title", "seo_description"].map((k) =>
                String(post[k] ?? ""),
              ),
            ),
            fields: {
              titleEn: "Rollback title",
              excerptEn: "",
              contentEn: JSON.stringify({ format: "html-v1", html: "<p>Preserve</p>" }),
              seoTitleEn: "",
              seoDescriptionEn: "",
            },
          },
        ],
      });
      await f.pool.execute("UPDATE posts SET title_en='',content_en=NULL WHERE id=?", [post.id]);
      const { createHomepageService } = await import("../dist/homepage/service.js");
      const grant = await f.auth.login({ username: "admin", password: f.secrets.masterPassword }),
        actor = await f.auth.authenticate(grant.accessToken);
      const hero = createHomepageService({ pool: f.pool, clock: f.clock });
      const out = resolve(process.env.HERO_EVIDENCE ?? join(root, "../hero-slider-evidence"));
      await mkdir(out, { recursive: true });
      const privateFile = join(out, `task-13-${ref.slice(0, 7)}-db.env`);
      t.after(() => unlink(privateFile));
      await writeFile(
        privateFile,
        Object.entries({
          DB_HOST: f.dbConfig.host,
          DB_PORT: f.dbConfig.port,
          DB_USER: f.dbConfig.user,
          DB_PASSWORD: f.dbConfig.password,
          DB_NAME: f.dbConfig.database,
        })
          .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`)
          .join("\n"),
        { mode: 0o600 },
      );
      const cli = async (action) =>
        JSON.parse(
          (
            await run(process.execPath, [join(backend, "dist/content/cli.js"), action], {
              env: { ...process.env, NODE_ENV: "test", BIBI_PRIVATE_ENV_FILE: privateFile },
              timeout: 30000,
            })
          ).stdout,
        );
      const { HOME_HERO_BLOCK_ID } = await import("../dist/homepage/definitions.js");
      const mediaId = randomUUID(),
        mediaFile = join(out, `task-13-${mediaId}.png`),
        bytes = pngImage(40, 60);
      await writeFile(mediaFile, bytes, { mode: 0o600 });
      await f.pool.execute(
        "INSERT INTO media(id,mime,size,width,height,path,created_at,updated_at) VALUES (?,'image/png',?,40,60,?,?,?)",
        [mediaId, bytes.length, mediaFile, f.clock.now(), f.clock.now()],
      );
      await hero.createSlide(
        {
          blockId: HOME_HERO_BLOCK_ID,
          title: "Rollback hero",
          imageDesktop: mediaId,
          active: true,
        },
        actor,
      );
      const before = async () =>
        Promise.all(
          ["page_blocks", "hero_slides", "posts", "content_schema_migrations", "media"].map(
            async (table) => (await f.pool.query(`SELECT * FROM ${table} ORDER BY 1`))[0],
          ),
        );
      const snapshot = await before();
      const status = await old.contentSchemaStatus(f.pool, join(backend, "content-migrations"));
      assert.equal(status.state, "complete");
      assert.equal(status.version, 8);
      assert.equal(Object.keys(status.migrationChecksums).length, ref.startsWith("bd45") ? 5 : 6);
      await old.assertContentReady(f.pool);
      assert.equal(
        (await oldPublic.createContentPublicService(f.pool, f.clock).listProducts()).length,
        74,
      );
      const admin = oldAdmin.createContentService(f.pool, f.clock),
        page = await admin.listPosts({}, actor);
      assert.equal((await admin.getPost(page.items[0].id, actor)).id, page.items[0].id);
      await oldSeed.seedContent(
        f.pool,
        JSON.parse(await readFile(join(backend, "content-seed.json"), "utf8")),
      );
      const actions = [];
      const content = await metadata.createContentMetadata(backend);
      assert.deepEqual(await cli("status"), status);
      await lifecycle.prepareContent(
        {},
        null,
        { dir: resolve(backend, ".."), manifest: { content } },
        {
          backupReceipt: { verified: true, profiles: true, sha256: "a".repeat(64), bytes: 100 },
          run: async (_config, _dir, action) => {
            actions.push(action);
            assert(["content-status", "content-seed"].includes(action));
            const result = await cli(action.slice(8));
            if (action === "content-seed") assert.equal(result.inserted, 0);
            return result;
          },
        },
      );
      assert(!actions.includes("content-migrate"));
      await assert.rejects(
        old.migrateContent(f.pool, join(backend, "content-migrations")),
        /newer/i,
      );
      assert.deepEqual(await before(), snapshot);
      assert.deepEqual(await readFile(mediaFile), bytes);
      assert.equal(
        Object.keys(
          (await current.contentSchemaStatus(f.pool, join(root, "backend/content-migrations")))
            .migrationChecksums,
        ).length,
        7,
      );
      const binary = await readFile(join(backend, "dist/content/schema.js"));
      await writeFile(
        join(out, `task-13-rollback-${ref.slice(0, 7)}.json`),
        JSON.stringify(
          {
            sha,
            backend,
            sourceFiles: files.length,
            schemaBinarySha256: createHash("sha256").update(binary).digest("hex"),
            actions,
            capability: 8,
            checksums: 7,
            preserved: true,
          },
          null,
          2,
        ),
      );
      console.log(
        `HERO_ACTUAL_ROLLBACK_OK ${sha}; seven-ledger readable; public/admin; old seed no-op; no migrate; DDL rejected; hero/media/EN-clear/markers preserved`,
      );
    },
  );
}
