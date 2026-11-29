import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AccountDto } from "../http/contracts";
import { resolvePrincipal, sqlDate, type UserRow } from "../auth/repository";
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
