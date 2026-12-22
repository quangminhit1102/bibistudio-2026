import type { BusinessId } from "../contracts";
import { digest } from "../import/identity";
// The unique public ID reserves the group across files, sessions and operators.
export function stableId(namespace: string, value: string) {
  const hash = digest([namespace, value]);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "4" + hash.slice(13, 16),
    "8" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-") as BusinessId;
}
export const groupId = (code: string) => stableId("sheet-sale/v1", code);
