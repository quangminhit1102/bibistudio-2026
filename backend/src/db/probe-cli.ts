import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readDbConfig } from "../config";
import { createCatalogue } from "../visitors/catalogue";
import { createDbPool } from "./pool";
import { readPrivateEnvironment } from "./private-env";
import {
  ReleaseProbeError,
  errorKind,
  rotateLegacyReleaseProbe,
  verifyReleaseProbe,
} from "./release-probe";
async function main() {
  const env = readPrivateEnvironment(process.env.BIBI_MAINTENANCE_ENV_FILE);
  const [releaseId, sourceSha, baseUrl, command, stagedFile, ...extra] = process.argv.slice(2);
  if (
    !/^[a-f0-9]{40}-[1-9][0-9]*$/.test(releaseId ?? "") ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !releaseId.startsWith(sourceSha + "-") ||
    (command !== undefined && (command !== "rotate-legacy" || !stagedFile || extra.length > 0))
  )
    throw new Error("Invalid release probe identity");
  const pool = createDbPool(readDbConfig(env));
  try {
    if (command === "rotate-legacy") {
      const staged = readPrivateEnvironment(stagedFile);
      await rotateLegacyReleaseProbe(
        {
          pool,
          baseUrl,
          origin: baseUrl,
          release: { releaseId, sourceSha },
          password: env.RELEASE_PROBE_PASSWORD ?? "",
        },
        staged.RELEASE_PROBE_PASSWORD ?? "",
      );
      console.log(JSON.stringify({ ok: true, releaseId, credentialChanged: true }));
      return;
    }
    const receipt = await verifyReleaseProbe({
      pool,
      baseUrl,
      origin: baseUrl,
      release: { releaseId, sourceSha },
      secret: env.RELEASE_PROBE_SECRET ?? "",
      password: env.RELEASE_PROBE_PASSWORD ?? "",
      catalogue: createCatalogue(
        JSON.parse(readFileSync(resolve(__dirname, "../../analytics-catalogue.json"), "utf8")),
      ),
    });
    console.log(JSON.stringify(receipt));
  } finally {
    await pool.end();
  }
}
void main().catch((error: unknown) => {
  const detail =
    error instanceof ReleaseProbeError
      ? { step: error.step, reason: error.reason }
      : { step: "setup", reason: errorKind(error) };
  console.error(
    JSON.stringify({
      ok: false,
      error: "Release DB/auth/analytics probe failed",
      ...detail,
    }),
  );
  process.exitCode = 1;
});
