import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertTestDatabaseTarget } from "./test-database.mjs";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const identifier = (name) => {
  assert.match(name, /^[a-zA-Z0-9_]+$/);
  return `\`${name}\``;
};
const encode = (value) =>
  Buffer.isBuffer(value)
    ? { binary: value.toString("base64") }
    : value !== null && typeof value === "object"
      ? JSON.stringify(value)
      : value;
const decode = (value) =>
  value !== null && typeof value === "object" ? Buffer.from(value.binary, "base64") : value;

// Intended only for the small, quiesced acceptance fixture.
export async function captureRecoveryState(pool, target) {
  assertTestDatabaseTarget(target);
  const [[current]] = await pool.query("SELECT DATABASE() name");
  assert.equal(current.name, target.database);
  const [metadata] = await pool.query(
    `SELECT table_name name, column_name col, column_key key_type, extra AS column_extra
       FROM information_schema.columns WHERE table_schema=DATABASE()
      ORDER BY table_name, ordinal_position`,
  );
  const tables = new Map();
  for (const { name, col, key_type: role, column_extra: extra } of metadata) {
    if (!tables.has(name)) tables.set(name, { columns: [], keys: [] });
    if (/\b(?:VIRTUAL|STORED) GENERATED\b/i.test(extra)) continue;
    const { columns, keys } = tables.get(name);
    if (role === "PRI") keys.push(columns.length);
    columns.push(col);
  }
  for (const [name, table] of tables) {
    const [rows] = await pool.query({
      sql: `SELECT ${table.columns.map(identifier).join(",")} FROM ${identifier(name)} LIMIT 10001`,
      rowsAsArray: true,
      jsonStrings: true,
    });
    assert(rows.length <= 10000, "Recovery snapshot exceeds the fixture row limit");
    table.rows = rows.map((row) => JSON.stringify(row.map(encode))).sort();
  }
  return tables;
}

export function recoveryDelta(before, after) {
  assert.deepEqual([...after.keys()], [...before.keys()]);
  const changed = [];
  for (const [table, target] of after) {
    const source = before.get(table);
    assert.deepEqual(target.columns, source.columns);
    assert.deepEqual(target.keys, source.keys);
    const old = new Set(source.rows);
    const current = new Set(target.rows);
    const removed = source.rows.filter((row) => !current.has(row));
    const added = target.rows.filter((row) => !old.has(row));
    if (!removed.length && !added.length) continue;
    assert(target.keys.length, "Cannot replay a changed table without a primary key");
    changed.push({
      table,
      columns: target.columns,
      keys: target.keys,
      removed: removed.map((row) => JSON.parse(row)),
      added: added.map((row) => JSON.parse(row)),
    });
  }
  return { before: hash([...before]), after: hash([...after]), changed };
}

export async function recoverRows(pool, target, delta) {
  assert.equal(hash([...(await captureRecoveryState(pool, target))]), delta.before);
  const connection = await pool.getConnection();
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS=0");
    await connection.beginTransaction();
    for (const { table, columns, keys, removed } of delta.changed)
      for (const row of removed) {
        const [result] = await connection.execute(
          `DELETE FROM ${identifier(table)} WHERE ${keys.map((i) => identifier(columns[i]) + "=?").join(" AND ")}`,
          keys.map((i) => decode(row[i])),
        );
        assert.equal(result.affectedRows, 1);
      }
    for (const { table, columns, added } of delta.changed)
      for (const row of added) {
        await connection.execute(
          `INSERT INTO ${identifier(table)}(${columns.map(identifier).join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
          row.map(decode),
        );
      }
    assert.equal(hash([...(await captureRecoveryState(connection, target))]), delta.after);
    await connection.commit();
  } finally {
    try {
      try {
        await connection.rollback();
      } finally {
        await connection.query("SET FOREIGN_KEY_CHECKS=1");
      }
    } catch (error) {
      connection.destroy();
      throw error;
    } finally {
      connection.release();
    }
  }
}
