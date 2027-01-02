import { businessSettings } from "../settings";
import { randomUUID } from "node:crypto";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import { reserveMasterCodes } from "../business-code";
import { insertRows } from "../batch-rows";
import type { BusinessId } from "../contracts";
import { customerValues } from "../customers/write";
import { digest } from "../import/identity";
import { importedItem, itemValues } from "../items/write";
import { customerIntent, type Row } from "../sheet-import/sheet";
import {
  requireErpPermission,
  requireErpTransaction,
  insertWorkbookOperations,
  auditWorkbookOperations,
  type AuthorizedErpTransaction,
} from "../transaction";

const conflict = () => new ApiError(409, "STALE_SHEET", "Danh mục đã thay đổi. Hãy kiểm tra lại.");

export async function writeMasters(
  c: AuthorizedErpTransaction,
  kind: "customers" | "items",
  rows: Row[],
  excluded: string[] = [],
) {
  const customers = kind === "customers";
  const defaultVat = customers ? (await businessSettings(c)).rate : 10;
  for (const grant of customers
    ? ["customers.view", "customers.create", "customers.import"]
    : ["sales_items.view", "sales_items.create"])
    await requireErpPermission(c, grant);
  const { actorId } = await requireErpTransaction(c);
  const assigned = await reserveMasterCodes(
    c,
    customers ? "KH" : "SP",
    rows.map((r) => r.values[0]),
    excluded,
  );
  for (let start = 0; start < rows.length; start += 200) {
    const [[control]] = await c.query<RowDataPacket[]>(
      "SELECT CAST(data_revision AS CHAR) revision,maintenance_job_id,NOW(3) stamp FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
    );
    if (!control || control.maintenance_job_id != null) throw conflict();
    const entries = rows.slice(start, start + 200).map(({ values }, i) => {
      const targetId = randomUUID() as BusinessId,
        key = randomUUID();
      const [code, name, unit, defaultPrice, barcode, itemType] = values;
      const dataRevision = String(BigInt(control.revision) + BigInt(i + 1));
      const base = { itemType, targetId, key, code, dataRevision, fromRevision: 0, toRevision: 1 };
      if (customers) {
        const intent = customerIntent(values);
        if (intent.changes.vat) intent.changes.vatRate = defaultVat;
        return {
          ...base,
          action: "customers.create",
          reason: intent.reason,
          payloadHash: digest({ code, intent }),
          fields: [
            ...customerValues(targetId, assigned[start + i], intent),
            "erp_native",
            1,
            1,
            control.stamp,
            control.stamp,
          ],
        };
      }
      const { input, reason, payloadHash } = importedItem(
        { code, name, unit, defaultPrice, barcode, itemType },
        key,
      );
      return {
        ...base,
        action: "sales_items.create",
        reason,
        payloadHash,
        fields: [assigned[start + i], ...itemValues(input), targetId, input.defaultPrice, 1],
      };
    });
    try {
      await insertRows(
        c,
        customers
          ? "INSERT INTO customers(id,code,name,kind,vat_enabled,vat_rate,phone,email,address,representative,notes,extra,code_provenance,active,revision,created_at,updated_at)"
          : "INSERT INTO sales_items(code,name,name_search,barcode,unit,public_id,default_price,active)",
        entries.map((e) => e.fields),
      );
    } catch (e) {
      if ((e as { code?: string }).code === "ER_DUP_ENTRY")
        throw new ApiError(
          409,
          customers ? "CUSTOMER_CODE_CONFLICT" : "ITEM_DUPLICATE",
          customers
            ? "Không thể cấp mã khách. Hãy thử lại."
            : "Trùng mã sản phẩm hoặc mã vạch. Hãy kiểm tra lại.",
        );
      throw e;
    }
    const [saved] = await c.query<RowDataPacket[]>(
      customers
        ? "SELECT * FROM customers WHERE id IN (?) FOR UPDATE"
        : "SELECT * FROM sales_items WHERE public_id IN (?) FOR UPDATE",
      [entries.map((r) => r.targetId)],
    );
    const byId = new Map(saved.map((r) => [customers ? r.id : r.public_id, r]));
    if (byId.size !== entries.length) throw conflict();
    const foreign = customers ? "customer_id" : "sales_item_id";
    await insertRows(
      c,
      `INSERT INTO erp_master_versions(public_id,entity_type,entity_identity,${foreign},revision,before_snapshot,after_snapshot,actor_id,reason)`,
      entries.map((e) => {
        const row = byId.get(e.targetId)!;
        return [
          randomUUID(),
          customers ? 0 : 1,
          e.targetId,
          row.id,
          row.revision,
          null,
          JSON.stringify({
            ...row,
            sheetCode: e.code,
            ...(!customers ? { itemType: e.itemType } : {}),
          }),
          actorId,
          e.reason,
        ];
      }),
    );
    const ops = await insertWorkbookOperations(
      c,
      entries.map((e) => {
        const row = byId.get(e.targetId)!;
        return {
          ...e,
          result: () =>
            customers
              ? { id: e.targetId, code: row.code, revision: row.revision, state: "active" }
              : { id: e.targetId, revision: 1 },
        };
      }),
    );
    const [advanced] = await c.execute<ResultSetHeader>(
      "UPDATE erp_aggregate_control SET data_revision=? WHERE id=1 AND data_revision=? AND maintenance_job_id IS NULL",
      [entries.at(-1)!.dataRevision, control.revision],
    );
    if (advanced.affectedRows !== 1) throw conflict();
    await auditWorkbookOperations(c, ops);
  }
}
