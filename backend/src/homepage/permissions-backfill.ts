import type { PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { permissionDefinitions } from "../authorization/registry";
import { lockRbacGate } from "../authorization/transaction";

export async function backfillHeroPermissions(connection: PoolConnection): Promise<void> {
  await lockRbacGate(connection, "exclusive", false);
  const [[ledger]] = await connection.query<RowDataPacket[]>(
    "SELECT ddl_hashes,state FROM content_schema_migrations WHERE version=7 FOR UPDATE",
  );
  if (!ledger) return;
  if (ledger.state !== "complete")
    throw new Error("Hero permissions require completed content migration 007");
  const hashes: Record<string, unknown> =
    typeof ledger.ddl_hashes === "string" ? JSON.parse(ledger.ddl_hashes) : ledger.ddl_hashes;
  if (!hashes || typeof hashes !== "object" || Array.isArray(hashes))
    throw new Error("Invalid Hero permissions metadata");
  const marker = hashes._heroPermissionsBackfill;
  if (marker !== undefined) {
    if (
      !marker ||
      typeof marker !== "object" ||
      Array.isArray(marker) ||
      Object.keys(marker).length !== 1 ||
      !("schema" in marker) ||
      marker.schema !== 1
    )
      throw new Error("Invalid Hero permissions backfill marker");
    return;
  }
  const [roles] = await connection.query<RowDataPacket[]>(`SELECT DISTINCT r.id FROM roles r
    JOIN role_permissions rp ON rp.role_id=r.id
    JOIN permissions p ON p.id=rp.permission_id
    WHERE r.full_access=0 AND p.code IN
      ('homepage.view','homepage.create','homepage.update','homepage.delete')
    ORDER BY r.id FOR UPDATE`);
  for (const permission of permissionDefinitions.filter((p) => p.code.startsWith("hero.")))
    await connection.execute("INSERT IGNORE INTO permissions(id,code,description) VALUES (?,?,?)", [
      permission.code,
      permission.code,
      permission.description,
    ]);
  for (const role of roles) {
    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT IGNORE INTO role_permissions(role_id,permission_id)
    SELECT rp.role_id,p.id FROM role_permissions rp
    JOIN permissions legacy ON legacy.id=rp.permission_id
    JOIN roles r ON r.id=rp.role_id AND r.full_access=0
    JOIN permissions p ON
     (legacy.code='homepage.view' AND p.code='hero.view') OR
     (legacy.code='homepage.create' AND p.code='hero.create') OR
     (legacy.code='homepage.update' AND p.code IN ('hero.update','hero.design','hero.publish')) OR
     (legacy.code='homepage.delete' AND p.code='hero.delete')
    WHERE r.id=?`,
      [role.id],
    );
    if (result.affectedRows > 0)
      await connection.execute("UPDATE roles SET revision=revision+1 WHERE id=?", [role.id]);
  }
  hashes._heroPermissionsBackfill = { schema: 1 };
  await connection.execute("UPDATE content_schema_migrations SET ddl_hashes=? WHERE version=7", [
    JSON.stringify(hashes),
  ]);
}
