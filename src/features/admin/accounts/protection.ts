import { PROBE_USERNAME } from "../../../../backend/src/db/probe-username";

export const protectedAccountMessage =
  "Tài khoản kiểm tra phát hành được bảo vệ, không thể chỉnh sửa trong quản trị";

export function isReleaseProbe(account?: { username?: string }): boolean {
  return account?.username?.trim().toLowerCase() === PROBE_USERNAME;
}
