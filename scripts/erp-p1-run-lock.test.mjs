import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { promisify } from "node:util";
import { withErpP1RunLock } from "./erp-p1-run-lock.mjs";

const run = promisify(execFile);
const moduleUrl = new URL("./erp-p1-run-lock.mjs", import.meta.url).href;
const invoke = (work) =>
  `import {withErpP1RunLock} from ${JSON.stringify(moduleUrl)}; await withErpP1RunLock(${work});`;

test("ERP P1 host lock excludes other processes and releases on failure", async () => {
  await assert.rejects(
    withErpP1RunLock(async () => {
      await assert.rejects(
        run(
          process.execPath,
          ["--input-type=module", "-e", invoke('() => console.log("entered")')],
          {
            cwd: "/",
            env: { ...process.env, TMPDIR: "/" },
          },
        ),
        (error) => error.stderr.includes("ERP_P1_RUN_BUSY") && error.stdout === "",
      );
      throw new Error("fixture failure");
    }),
    /fixture failure/,
  );
  assert.equal(await withErpP1RunLock(() => "entered"), "entered");
});

test("ERP P1 host lock releases when the holder exits unexpectedly", async (t) => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      invoke('() => {console.log("held"); return new Promise(() => setInterval(() => {}, 1000));}'),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
  });
  await Promise.race([
    once(child.stdout, "data").then(([data]) => assert.equal(String(data).trim(), "held")),
    closed.then(() => assert.fail("Lock holder exited before entry")),
  ]);
  await assert.rejects(
    withErpP1RunLock(() => assert.fail("Entered locked work")),
    /ERP_P1_RUN_BUSY/,
  );
  child.kill("SIGKILL");
  await closed;
  assert.equal(await withErpP1RunLock(() => "entered"), "entered");
});
