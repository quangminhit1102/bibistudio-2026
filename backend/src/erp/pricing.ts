import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../http/errors";
import type { BusinessId, InternalId, Decimal } from "./contracts";
import { parseDecimal, parseNativePrice, formatDecimal, QUANTITY_PRICE } from "./decimal";

export type ResolvedPrice = {
  salesItemId: InternalId;

  defaultRevision: number;
  cellGeneration: number;
} & ({ price: Decimal; source: "default" | "custom" } | { price: null; source: "manual" });

// X is the committed action of this exact generation, not a numeric price.
// Version and operation survive result compaction and aggregate rebuilds.
export const manualJoin = `
 LEFT JOIN customer_price_versions pv ON pv.customer_id=pc.customer_id AND pv.sales_item_id=pc.sales_item_id AND pv.generation=pc.generation
 LEFT JOIN erp_operations manual ON manual.id=pv.operation_id AND manual.action='pricing.manual' AND manual.state=1`;

interface PriceRow extends RowDataPacket {
  salesItemId: string;
  defaultPrice: string | null;
  customPrice: string | null;
  defaultRevision: string;
  cellGeneration: string;
}

function validatePair(customerId: BusinessId, skuIds: InternalId[]) {
  if (
    typeof customerId !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(customerId)
  )
    throw new ApiError(400, "INVALID_ID", "Mã khách hàng phải là UUID");
  for (const id of skuIds)
    if (typeof id !== "string" || !/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n)
      throw new ApiError(400, "INVALID_ID", "Mã nội bộ SKU không hợp lệ");
}
function revision(value: string, minimum: number): number {
  if (
    typeof value !== "string" ||
    !/^\d+$/.test(value) ||
    BigInt(value) > BigInt(Number.MAX_SAFE_INTEGER) ||
    BigInt(value) < BigInt(minimum)
  )
    throw new ApiError(400, "NUMERIC_RANGE", "Phiên bản giá vượt giới hạn số nguyên chính xác");
  return Number(value);
}
function conflict(): never {
  throw new ApiError(409, "PRICE_CONFLICT", "Giá đã thay đổi; vui lòng tải lại");
}

export function normalizeSearchName(value: string): string {
  return value
    .normalize("NFC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/g, "d")
    .replace(/\s+/gu, " ")
    .trim()
    .normalize("NFC");
}

export async function resolvePrices(
  c: PoolConnection,
  customerId: BusinessId,
  skuIds: InternalId[],
): Promise<ResolvedPrice[]> {
  if (!Array.isArray(skuIds) || skuIds.length > 100)
    throw new ApiError(400, "NUMERIC_RANGE", "Mỗi lần phân giải tối đa 100 SKU");
  validatePair(customerId, skuIds);
  const ids = [...new Set(skuIds)];
  if (ids.length === 0) return [];
  const [rows] = await c.execute<PriceRow[]>(
    `SELECT CAST(s.id AS CHAR) salesItemId,s.default_price defaultPrice,CAST(s.default_revision AS CHAR) defaultRevision,manual.id manualId,p.price customPrice,CAST(COALESCE(pc.generation,0) AS CHAR) cellGeneration
     FROM sales_items s JOIN customers c ON c.id=? AND c.active=1 AND c.deleted_at IS NULL
     LEFT JOIN price_cells pc ON pc.sales_item_id=s.id AND pc.customer_id=c.id
     ${manualJoin}
     LEFT JOIN customer_prices p ON p.sales_item_id=s.id AND p.customer_id=c.id
     WHERE s.id IN (${ids.map(() => "?").join(",")}) AND s.active=1 AND s.archived_at IS NULL AND s.deleted_at IS NULL`,
    [customerId, ...ids],
  );
  if (rows.length !== ids.length)
    throw new ApiError(
      404,
      "MASTER_NOT_FOUND",
      "Không tìm thấy khách hàng hoặc SKU đang hoạt động",
    );
  const resolved = new Map<string, ResolvedPrice>();
  for (const row of rows) {
    if (row.defaultPrice === null || row.defaultPrice.trim() === "")
      throw new ApiError(400, "POSITIVE_PRICE_REQUIRED", "SKU bắt buộc có giá mặc định dương");
    const defaultPrice = parseNativePrice(row.defaultPrice);
    const custom = row.customPrice !== null && parseDecimal(row.customPrice, QUANTITY_PRICE) !== 0n;
    const price = custom ? parseNativePrice(row.customPrice!) : defaultPrice;
    resolved.set(row.salesItemId, {
      salesItemId: row.salesItemId as InternalId,
      ...(row.manualId
        ? { price: null, source: "manual" as const }
        : {
            price: formatDecimal(price, QUANTITY_PRICE.scale),
            source: custom ? ("custom" as const) : ("default" as const),
          }),
      defaultRevision: revision(row.defaultRevision, 1),
      cellGeneration: revision(row.cellGeneration, 0),
    });
  }
  return ids.map((id) => resolved.get(id)!);
}

// Caller owns the transaction; mutations and version evidence must commit together.
export async function setPrice(
  c: PoolConnection,
  pair: { customerId: BusinessId; salesItemId: InternalId },
  price: Decimal | null,
  expectedGeneration: number,
): Promise<number> {
  if (
    !Number.isSafeInteger(expectedGeneration) ||
    expectedGeneration < 0 ||
    expectedGeneration >= Number.MAX_SAFE_INTEGER
  )
    throw new ApiError(400, "NUMERIC_RANGE", "Phiên bản giá không hợp lệ");
  const afterPrice =
    price === null ? null : formatDecimal(parseNativePrice(price), QUANTITY_PRICE.scale);
  validatePair(pair.customerId, [pair.salesItemId]);
  const [customers] = await c.execute<RowDataPacket[]>(
    "SELECT id FROM customers WHERE id=? AND active=1 AND deleted_at IS NULL LOCK IN SHARE MODE",
    [pair.customerId],
  );
  const [items] = await c.execute<RowDataPacket[]>(
    "SELECT default_price FROM sales_items WHERE id=? AND active=1 AND archived_at IS NULL AND deleted_at IS NULL LOCK IN SHARE MODE",
    [pair.salesItemId],
  );
  if (customers.length !== 1 || items.length !== 1)
    throw new ApiError(
      404,
      "MASTER_NOT_FOUND",
      "Không tìm thấy khách hàng hoặc SKU đang hoạt động",
    );
  if (items[0].default_price === null || items[0].default_price.trim() === "")
    throw new ApiError(400, "POSITIVE_PRICE_REQUIRED", "SKU bắt buộc có giá mặc định dương");
  parseNativePrice(items[0].default_price);
  const next = expectedGeneration + 1;
  if (expectedGeneration === 0) {
    try {
      await c.execute(
        "INSERT INTO price_cells(customer_id,sales_item_id,generation) VALUES(?,?,1)",
        [pair.customerId, pair.salesItemId],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "ER_DUP_ENTRY") conflict();
      throw error;
    }
  } else {
    const [changed] = await c.execute<ResultSetHeader>(
      "UPDATE price_cells SET generation=? WHERE customer_id=? AND sales_item_id=? AND generation=?",
      [String(next), pair.customerId, pair.salesItemId, String(expectedGeneration)],
    );
    if (changed.affectedRows !== 1) conflict();
  }
  const [before] = await c.execute<RowDataPacket[]>(
    "SELECT price FROM customer_prices WHERE customer_id=? AND sales_item_id=? FOR UPDATE",
    [pair.customerId, pair.salesItemId],
  );
  const beforePrice = before[0]?.price ?? null;
  if (afterPrice === null)
    await c.execute("DELETE FROM customer_prices WHERE customer_id=? AND sales_item_id=?", [
      pair.customerId,
      pair.salesItemId,
    ]);
  else
    await c.execute(
      "INSERT INTO customer_prices(customer_id,sales_item_id,price) VALUES(?,?,?) ON DUPLICATE KEY UPDATE price=VALUES(price)",
      [pair.customerId, pair.salesItemId, afterPrice],
    );
  await c.execute(
    "INSERT INTO customer_price_versions(customer_id,sales_item_id,generation,before_state,after_state,before_price,after_price,reason) VALUES(?,?,?,?,?,?,?,?)",
    [
      pair.customerId,
      pair.salesItemId,
      String(next),
      beforePrice === null ? 0 : 1,
      afterPrice === null ? 0 : 1,
      beforePrice,
      afterPrice,
      afterPrice === null ? "Đặt lại giá mặc định" : "Thiết lập giá khách hàng",
    ],
  );
  return next;
}
