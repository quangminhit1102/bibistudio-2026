import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const repository = resolve(import.meta.dirname, "..");

export async function cleanRevision() {
  const git = async (...args) => (await run("git", args, { cwd: repository })).stdout.trim();
  if (await git("status", "--porcelain", "--untracked-files=no"))
    throw new Error("ERP P1 evidence requires a clean tracked worktree");
  return git("rev-parse", "HEAD");
}

export async function archiveSource(directory, revision, paths) {
  const archive = directory + ".tar";
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await run("git", ["archive", "--format=tar", "--output", archive, revision, ...paths], {
      cwd: repository,
    });
    await run("tar", ["-xf", archive, "-C", directory]);
  } finally {
    await rm(archive, { force: true });
  }
}

export async function linkFixtureCredential(directory) {
  if (process.env.BIBI_TEST_DB_PASSWORD) return;
  await mkdir(join(directory, ".superpowers"), { mode: 0o700 });
  await symlink(
    join(repository, ".superpowers/auth-test-db.env"),
    join(directory, ".superpowers/auth-test-db.env"),
  );
}

export async function buildBackend(backend) {
  await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: backend });
  await run("npm", ["run", "build"], { cwd: backend });
}

export async function runtimeDigest(dist) {
  const paths = (await readdir(dist, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  if (!paths.length) throw new Error("ERP P1 backend runtime is empty");
  const digest = createHash("sha256");
  for (const path of paths) {
    const hash = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
    digest.update(JSON.stringify([path.slice(dist.length + 1), hash]));
  }
  return digest.digest("hex");
}
