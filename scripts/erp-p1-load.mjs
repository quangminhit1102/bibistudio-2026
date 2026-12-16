import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { describeSeed } from "./erp-p1-load-evidence.mjs";
import { withErpP1RunLock } from "./erp-p1-run-lock.mjs";
import {
  archiveSource,
  buildBackend,
  cleanRevision,
  linkFixtureCredential,
  runtimeDigest,
} from "./erp-p1-run-source.mjs";
import { guardTarget, isolatedTarget, inspectIsolatedTarget } from "./erp-p1-run-target.mjs";

export { describeSeed };

export function runErpLoad(options) {
  return withErpP1RunLock(async () => {
    await inspectIsolatedTarget(isolatedTarget());
    describeSeed(options.scale, options.years, options.seed);
    if (!Number.isSafeInteger(options.seconds) || options.seconds < 1 || !options.output)
      throw new Error("Positive seconds and a private output path are required");
    const revision = await cleanRevision();
    const directory = await mkdtemp(join(tmpdir(), "bibi-erp-p1-load-"));
    try {
      const source = join(directory, "source");
      await archiveSource(source, revision, ["backend", "scripts"]);
      await linkFixtureCredential(source);
      await buildBackend(join(source, "backend"));
      const dist = join(source, "backend/dist");
      const runtimeSha256 = await runtimeDigest(dist);
      const verifySource = async () => {
        if (revision !== (await cleanRevision()) || runtimeSha256 !== (await runtimeDigest(dist)))
          throw new Error("ERP load source or runtime changed");
      };
      await verifySource();
      const { runLoad } = await import(
        pathToFileURL(join(source, "scripts/erp-p1-load-runtime.mjs"))
      );
      return await runLoad(options, {
        measurement: { revision, runtimeSha256, startedAt: new Date().toISOString() },
        verifySource,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      scale: { type: "string" },
      years: { type: "string" },
      seconds: { type: "string" },
      seed: { type: "string" },
      output: { type: "string" },
      "verify-harness": { type: "boolean" },
    },
  });
  const verify = Boolean(values["verify-harness"]);
  if (verify && Object.keys(values).length !== 1)
    throw new Error("Harness verification takes no other options");
  const options = {
    scale: Number(values.scale),
    years: Number(values.years),
    seconds: Number(values.seconds),
    seed: Number(values.seed),
    output: values.output,
  };
  const result = await (verify
    ? withErpP1RunLock(async () => {
        guardTarget();
        const { runLoad } = await import("./erp-p1-load-runtime.mjs");
        return runLoad(options, { verify: true });
      })
    : runErpLoad(options));
  console.log(result.ok ? (verify ? "ERP_LOAD_HARNESS_OK" : "ERP_LOAD_OK") : "ERP_LOAD_BLOCKED");
  if (verify) console.log(JSON.stringify(result));
  else
    console.log(
      JSON.stringify({ p95: result.p95, mismatches: result.mismatches, gates: result.gates }),
    );
  if (!result.ok) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.sql ? (error.code ?? "Database operation failed") : error.message);
    process.exitCode = 1;
  });
}
