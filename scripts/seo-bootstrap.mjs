import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { root, isMain } from "./runtime.mjs";

export async function prepareSeoBootstrap({ sha, output, repository = root }) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("An exact reviewed merge SHA is required");
  const git = (args) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  if (git(["rev-parse", "--is-shallow-repository"]) !== "false")
    throw new Error("Unshallow the reviewed source checkout first");
  if (git(["rev-parse", `${sha}^{commit}`]) !== sha) throw new Error("Source commit mismatch");
  const files = git(["ls-tree", "-r", sha, "ops"])
    .split("\n")
    .map((entry) => {
      const match = entry.match(/^100(?:644|755) blob [a-f0-9]+\t(ops\/[a-z0-9_./-]+)$/);
      if (!match || match[1].split("/").includes(".."))
        throw new Error("Unsupported tracked tools entry");
      return match[1];
    });
  for (const script of [
    "scripts/seo-host-proof.mjs",
    "scripts/runtime.mjs",
    "scripts/seo-bootstrap.mjs",
  ])
    files.push(script);
  if (!files.includes("ops/seo-routing.cjs") || !files.includes("ops/passenger/app.cjs"))
    throw new Error("Commit predates SEO hosting tools");
  const sources = files.map((file) => [
    file,
    execFileSync("git", ["show", `${sha}:${file}`], { cwd: repository }),
  ]);
  await mkdir(output);
  const sums = [];
  for (const [file, bytes] of sources) {
    const name = "files/" + file;
    await mkdir(dirname(join(output, name)), { recursive: true });
    await writeFile(join(output, name), bytes, { mode: 0o600 });
    sums.push(createHash("sha256").update(bytes).digest("hex") + "  " + name);
  }
  const installer = `#!/bin/sh
set -eu
test "$#" -eq 2 || { echo 'Usage: sh bootstrap.sh <existing-tools-dir> <existing-app-dir>' >&2; exit 1; }
TOOLS=$1
APP=$2
case "$TOOLS:$APP" in /*:/*) ;; *) exit 1;; esac
test "$TOOLS" != / || exit 1
test "$APP" != / || exit 1
test "$TOOLS" != "$APP" || exit 1
test -d "$TOOLS" || exit 1
test -d "$APP" || exit 1
test ! -L "$TOOLS" || exit 1
test ! -L "$APP" || exit 1
cd "$(dirname "$0")"
test "$(cat SOURCE_SHA)" = '${sha}'
node --input-type=commonjs - "$TOOLS" "$APP" <<'VERIFY_INVENTORY'
const fs=require('node:fs'),path=require('node:path');
for(const destination of process.argv.slice(2)){if(!path.isAbsolute(destination)||path.resolve(destination)!==destination||fs.realpathSync(destination)!==destination)throw Error('Noncanonical or linked bootstrap destination');}
const expected=new Set(${JSON.stringify([...sources.map(([name]) => "files/" + name), "bootstrap.sh", "SOURCE_SHA", "SHA256SUMS"])});
const directories=new Set();
for(const file of expected){let dir=path.dirname(file);while(dir!=='.'){directories.add(dir);dir=path.dirname(dir);}}
const found=new Set();
function walk(dir){for(const entry of fs.readdirSync(dir)){const name=dir==='.'?entry:dir+'/'+entry;const info=fs.lstatSync(name);if(info.isSymbolicLink())throw Error('Bootstrap symlink');if(info.isDirectory()){if(!directories.has(name))throw Error('Unexpected bootstrap directory');walk(name);}else{if(!info.isFile()||!expected.has(name))throw Error('Unexpected bootstrap file');found.add(name);}}}
walk('.');
if(found.size!==expected.size)throw Error('Missing bootstrap entry');
const listed=fs.readFileSync('SHA256SUMS','utf8').trim().split('\\n').map(line=>{const m=line.match(/^[a-f0-9]{64}  ([a-zA-Z0-9_./-]+)$/);if(!m)throw Error('Invalid checksum inventory');return m[1];});
if(listed.length!==expected.size-1||new Set(listed).size!==listed.length||listed.some(name=>!expected.has(name)||name==='SHA256SUMS'))throw Error('Checksum inventory mismatch');
VERIFY_INVENTORY
sha256sum -c SHA256SUMS
for file in ${files
    .filter((name) => name.endsWith(".cjs"))
    .map((name) => "files/" + name)
    .join(" ")}; do node --check "$file"; done
test ! -L "$APP/app.cjs"
test ! -L "$APP/app.cjs.next-${sha}"
for file in ${files
    .filter((name) => name.startsWith("ops/"))
    .map((name) => "files/" + name)
    .join(" ")}; do
  relative=\${file#files/ops/}
  test ! -L "$TOOLS/$relative"
  test ! -L "$TOOLS/$relative.next-${sha}"
  parent=$(dirname "$relative")
  while test "$parent" != .; do
    test ! -L "$TOOLS/$parent"
    parent=$(dirname "$parent")
  done
done
BACKUP="$TOOLS/.bootstrap-${sha}-$(date +%s)"
mkdir "$BACKUP"
cp -p "$APP/app.cjs" "$BACKUP/app.cjs"
for file in ${files
    .filter((name) => name.startsWith("ops/"))
    .map((name) => "files/" + name)
    .join(" ")}; do
  relative=\${file#files/ops/}
  if test -e "$TOOLS/$relative"; then
    mkdir -p "$BACKUP/tools/$(dirname "$relative")"
    cp -p "$TOOLS/$relative" "$BACKUP/tools/$relative"
  fi
done
for file in ${files
    .filter((name) => name.startsWith("ops/"))
    .map((name) => "files/" + name)
    .join(" ")}; do
  relative=\${file#files/ops/}
  mkdir -p "$TOOLS/$(dirname "$relative")"
  cp "$file" "$TOOLS/$relative.next-${sha}"
  chmod 600 "$TOOLS/$relative.next-${sha}"
  mv "$TOOLS/$relative.next-${sha}" "$TOOLS/$relative"
done
cp files/ops/passenger/app.cjs "$APP/app.cjs.next-${sha}"
chmod 600 "$APP/app.cjs.next-${sha}"
mv "$APP/app.cjs.next-${sha}" "$APP/app.cjs"
for file in ${files
    .filter((name) => name.startsWith("ops/"))
    .map((name) => "files/" + name)
    .join(" ")}; do
  relative=\${file#files/ops/}
  cmp "$file" "$TOOLS/$relative"
done
cmp files/ops/passenger/app.cjs "$APP/app.cjs"
echo 'BOOTSTRAP_VERIFIED ${sha}'
echo "Backup: $BACKUP"
echo 'No activation, restart, pointer switch, migration or deployment performed.'
`;
  await writeFile(join(output, "bootstrap.sh"), installer, { mode: 0o700 });
  await writeFile(join(output, "SOURCE_SHA"), sha + "\n", { mode: 0o600 });
  sums.push(createHash("sha256").update(installer).digest("hex") + "  bootstrap.sh");
  sums.push(
    createHash("sha256")
      .update(sha + "\n")
      .digest("hex") + "  SOURCE_SHA",
  );
  await writeFile(join(output, "SHA256SUMS"), sums.join("\n") + "\n", { mode: 0o600 });
  return {
    sha,
    files: sums.length,
    checksumsSha256: createHash("sha256")
      .update(sums.join("\n") + "\n")
      .digest("hex"),
  };
}
if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: { sha: { type: "string" }, output: { type: "string" } },
  });
  if (!values.output) throw new Error("--output <new persistent directory> is required");
  console.log(
    JSON.stringify(await prepareSeoBootstrap({ sha: values.sha, output: resolve(values.output) })),
  );
}
