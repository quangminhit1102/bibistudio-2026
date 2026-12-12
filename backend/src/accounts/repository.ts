import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AccountDto } from "../http/contracts";
import { resolvePrincipal, sqlDate, type UserRow } from "../auth/repository";
export async function resolveAccountLabels(
  connection: PoolConnection,
  ids: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  const labels = new Map(unique.map((id) => [id, "Tài khoản đã xóa"]));
  if (!unique.length) return labels;
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT id,display_name,username FROM users WHERE id IN (${unique.map(() => "?").join(",")})`,
    unique,
  );
  for (const row of rows)
    labels.set(row.id, row.display_name?.trim() || row.username?.trim() || "Tài khoản đã xóa");
  return labels;
}
export async function accountDto(connection: PoolConnection, user: UserRow): Promise<AccountDto> {
  const [[security]] = await connection.execute<RowDataPacket[]>(
    "SELECT admin_unlock_required,locked_until FROM user_login_security WHERE user_id=?",
    [user.id],
  );
  return {
    loginLock: {
      adminUnlockRequired: Boolean(security?.admin_unlock_required),
      retryAt: security?.locked_until ? sqlDate(security.locked_until).toISOString() : null,
    },
    ...(await resolvePrincipal(connection, user)),
    active: Boolean(user.active),
    createdAt: sqlDate(String(user.created_at)).toISOString(),
    updatedAt: sqlDate(String(user.updated_at)).toISOString(),
  };
}
