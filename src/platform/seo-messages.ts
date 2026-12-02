import { foundationMessageKeys } from "./site-contract.ts";

const snapshotKeys = new Set<string>(foundationMessageKeys);

export function foundationSnapshotMessages(
  messages: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(messages).filter(([key]) => snapshotKeys.has(key)));
}
