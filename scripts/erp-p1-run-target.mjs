import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { assertTestDatabaseTarget, TEST_MYSQL_IMAGE } from "./test-database.mjs";

const run = promisify(execFile);
const targets = {
  mariadb: [
    33384,
    "bibi-auth-test-mariadb-20261104",
    "admin-auth-mariadb-20261104",
    TEST_MYSQL_IMAGE,
  ],
  mysql: [33385, "bibi-erp-review-mysql8413", "erp-p1-task3-review", "mysql:8.4.13"],
};

export function guardTarget() {
  const host = process.env.BIBI_TEST_DB_HOST || "127.0.0.1";
  assertTestDatabaseTarget({ host, database: "bibi_test_0123456789abcdef" });
  if (process.env.NODE_ENV === "production") throw new Error("Refusing production");
  return host;
}

export function isolatedTarget() {
  const host = guardTarget();
  const flavor = process.env.BIBI_TEST_DB_FLAVOR || "mariadb";
  const target = Object.hasOwn(targets, flavor) ? targets[flavor] : null;
  if (
    !target ||
    host !== "127.0.0.1" ||
    Number(process.env.BIBI_TEST_DB_PORT || 33384) !== target[0] ||
    (process.env.BIBI_TEST_DB_CONTAINER || "bibi-auth-test-mariadb-20261104") !== target[1]
  )
    throw new Error("ERP P1 evidence requires a supported isolated test DB container");
  return { flavor, target, host };
}

export async function inspectIsolatedTarget({ flavor, target, host }) {
  const { stdout } = await run("docker", [
    "inspect",
    "--format",
    '{{.State.Running}} {{.Config.Image}} {{index .Config.Labels "bibi.owner"}} {{json .NetworkSettings.Ports}}',
    target[1],
  ]);
  const [running, image, owner, ports] = stdout.trim().split(" ", 4);
  assert.equal(running, "true");
  assert.equal(image, target[3]);
  assert.equal(owner, target[2]);
  assert.deepEqual(JSON.parse(ports)["3306/tcp"], [{ HostIp: host, HostPort: String(target[0]) }]);
  return flavor;
}
