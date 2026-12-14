import mysql, {
  type Pool,
  type QueryResult,
  type QueryOptions,
  type QueryValues,
  type ExecuteValues,
  type PoolConnection,
} from "mysql2/promise";
import type { DbConfig } from "../config";

export type DatabaseObservation = {
  kind: "pool" | "query" | "transaction" | "lock" | "retry";
  durationMs: number;
  outcome: "ok" | "error";
  attempt?: number;
  lockPhase?: "acquire" | "release";
};
export type DatabaseObserver = (event: DatabaseObservation) => void;
const observers = new WeakMap<object, DatabaseObserver>();
const instrumented = new WeakSet<PoolConnection>();

export function observeDatabase(source: object, event: DatabaseObservation): void {
  try {
    observers.get(source)?.(event);
  } catch {
    /* Metrics cannot change a database outcome. */
  }
}

export async function measureDatabase<T>(
  source: object,
  kind: DatabaseObservation["kind"],
  work: () => Promise<T>,
  details: Pick<DatabaseObservation, "lockPhase"> = {},
): Promise<T> {
  const start = performance.now();
  let outcome: DatabaseObservation["outcome"] = "error";
  try {
    const result = await work();
    outcome = "ok";
    return result;
  } finally {
    observeDatabase(source, { kind, durationMs: performance.now() - start, outcome, ...details });
  }
}

function instrumentConnection(connection: PoolConnection, observer?: DatabaseObserver) {
  if (observer) observers.set(connection, observer);
  if (instrumented.has(connection)) return;
  instrumented.add(connection);
  const query = connection.query.bind(connection);
  connection.query = <T extends QueryResult>(sql: string | QueryOptions, values?: QueryValues) =>
    measureDatabase(connection, "query", () =>
      query<T>(typeof sql === "string" ? { sql } : sql, values),
    );
  const execute = connection.execute.bind(connection);
  connection.execute = <T extends QueryResult>(
    sql: string | QueryOptions,
    values?: ExecuteValues,
  ) =>
    measureDatabase(connection, "query", () =>
      execute<T>(typeof sql === "string" ? { sql } : sql, values),
    );
  for (const method of ["beginTransaction", "commit", "rollback"] as const) {
    const run = connection[method].bind(connection);
    connection[method] = () => measureDatabase(connection, "query", run);
  }
}

export function createDbPool(
  config: DbConfig,
  {
    acquireTimeoutMs = 5000,
    observer,
  }: { acquireTimeoutMs?: number; observer?: DatabaseObserver } = {},
): Pool {
  const pool = mysql.createPool({
    ...config,
    timezone: "Z",
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    charset: "utf8mb4",
    waitForConnections: true,
    queueLimit: 20,
    connectTimeout: 5000,
    enableKeepAlive: true,
    multipleStatements: false,
  });
  if (observer) observers.set(pool, observer);
  pool.on("connection", (connection) => {
    connection.query("SET time_zone = '+00:00'");
  });
  const acquire = pool.getConnection.bind(pool);
  pool.getConnection = () =>
    measureDatabase(
      pool,
      "pool",
      () =>
        new Promise<PoolConnection>((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            settled = true;
            reject(
              Object.assign(new Error("Database connection acquisition timed out"), {
                code: "POOL_ACQUIRE_TIMEOUT",
              }),
            );
          }, acquireTimeoutMs);
          acquire().then(
            (connection) => {
              clearTimeout(timer);
              if (settled) connection.release();
              else {
                settled = true;
                instrumentConnection(connection, observer);
                resolve(connection);
              }
            },
            (error) => {
              clearTimeout(timer);
              if (!settled) {
                settled = true;
                reject(
                  error.message === "Queue limit reached."
                    ? Object.assign(error, { code: "POOL_QUEUE_FULL" })
                    : error,
                );
              }
            },
          );
        }),
    );
  // Direct reads must use the same bounded acquisition path as transactions.
  pool.query = async <T extends QueryResult>(sql: string | QueryOptions, values?: QueryValues) => {
    const connection = await pool.getConnection();
    try {
      return await connection.query<T>(typeof sql === "string" ? { sql } : sql, values);
    } finally {
      connection.release();
    }
  };
  pool.execute = async <T extends QueryResult>(
    sql: string | QueryOptions,
    values?: ExecuteValues,
  ) => {
    const connection = await pool.getConnection();
    try {
      return await connection.execute<T>(typeof sql === "string" ? { sql } : sql, values);
    } finally {
      connection.release();
    }
  };
  return pool;
}
