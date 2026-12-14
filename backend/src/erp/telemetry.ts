import { createHmac, randomBytes } from "node:crypto";

type ErpQueryEvent = { fingerprint: string; durationMs: number; rows: number; requestId: string };
const key = randomBytes(32);

function opaque(domain: string, value: string) {
  return createHmac("sha256", key).update(domain).update("\0").update(value).digest("hex");
}

export function scrubErpQuery({ fingerprint, durationMs, rows, requestId }: ErpQueryEvent) {
  return {
    fingerprint: opaque("query", fingerprint),
    requestId: opaque("request", requestId),
    durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0,
    rows: Number.isSafeInteger(rows) && rows >= 0 ? rows : 0,
  };
}

export function recordErpQuery(event: ErpQueryEvent): void {
  console.info("erp.query", scrubErpQuery(event));
}
