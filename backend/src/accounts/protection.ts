import { PROBE_USERNAME } from "../db/probe-username";
import { ApiError } from "../http/errors";

export function assertAccountEditable(username: string): void {
  if (username.trim().toLowerCase() === PROBE_USERNAME)
    throw new ApiError(
      403,
      "PROTECTED_ACCOUNT",
      "Tài khoản kiểm tra phát hành được bảo vệ, không thể chỉnh sửa trong quản trị",
    );
}
