import {
  backupStatus,
  recoveryHold,
  linkedDrafts,
  distinctDrafts,
  cancelDraft,
} from "./deletion-controls";
import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { RowDataPacket } from "mysql2/promise";
import type { AuthPrincipal } from "../auth/service";
import type { BusinessId, EngineContext } from "./contracts";
import { ApiError } from "../http/errors";
import { validate } from "../http/validation";
import { filterDigest } from "./read/context";
import {
  commitOperation,
  requireErpTransaction,
  withErpWrite,
  writeErpAudit,
  type AuthorizedErpTransaction,
} from "./transaction";

const target = z.strictObject({
  kind: z.enum(["customers", "items"]),
  id: z.guid().toLowerCase(),
  revision: z.int().positive(),
});
const command = z
  .strictObject({
    mode: z.enum(["trash", "purge", "restore", "undo"]),
    rows: z.array(target).min(1).max(25),
    cancelDrafts: z.boolean().default(false),
    token: z
      .string()
      .regex(/^\d{13}\.[a-f0-9]{64}$/)
      .optional(),
  })
  .refine(
    (x) =>
      new Set(x.rows.map((r) => r.kind + r.id)).size === x.rows.length &&
      (x.rows.length === 1 || ["restore", "trash", "undo"].includes(x.mode)),
  );
type Row = z.infer<typeof target>;
type Mode = z.infer<typeof command>["mode"];
type DB = AuthorizedErpTransaction;
const deny = () => new ApiError(403, "FORBIDDEN", "Không có quyền thực hiện thao tác này.");
const stale = () =>
  new ApiError(409, "DELETE_CHANGED", "Dữ liệu đã thay đổi hoặc hết hạn. Vui lòng xem lại.");
const scope = (r: Row) => (r.kind === "customers" ? "customers" : "sales_items");
export function checkAccess(mode: Mode, admin: boolean) {
  if ((mode === "purge" || mode === "restore") && !admin) throw deny();
}
export function impactBlock(mode: Mode, links: number, drafts: number, stock: number) {
  if (mode === "purge" && links)
    return "Còn liên kết với chứng từ, sổ kho hoặc dữ liệu đối soát. Hãy dùng Xóa để giữ lịch sử.";
  if (mode === "trash" && drafts)
    return "Còn phiếu nháp. Hãy đổi khách hàng hoặc sản phẩm trên phiếu trước khi xóa.";
  if (mode === "trash" && stock) return "Sản phẩm còn số dư kho. Hãy kiểm kê trước khi xóa.";
  return "";
}
async function inspect(c: DB, r: Row, mode: Mode, actor: string, admin: boolean) {
  const customer = r.kind === "customers",
    table = scope(r),
    field = customer ? "customer_id" : "sales_item_id";
  const [[record]] = await c.execute<RowDataPacket[]>(
    customer
      ? "SELECT * FROM customers WHERE id=? AND code_provenance='erp_native' FOR UPDATE"
      : "SELECT * FROM sales_items WHERE public_id=? AND legacy_identity IS NULL AND archived_at IS NULL FOR UPDATE",
    [r.id],
  );
  if (!record)
    throw new ApiError(
      409,
      "PROTECTED_RECORD",
      "Bản ghi không còn hoặc được quản lý bởi nguồn khác.",
    );
  if (
    Number(record.revision) !== r.revision ||
    (mode !== "purge" && Boolean(record.deleted_at) !== ["restore", "undo"].includes(mode))
  )
    throw stale();
  const id = record.id;
  // Older mappings can use business_id without a physical foreign key.
  const [[source]] = await c.execute<RowDataPacket[]>(
    `SELECT 1 AS linked WHERE EXISTS(SELECT 1 FROM erp_publication_entities WHERE business_id=?)
 OR EXISTS(SELECT 1 FROM legacy_mappings WHERE business_id=?)
 OR EXISTS(SELECT 1 FROM erp_master_versions WHERE entity_type=? AND entity_identity=? AND JSON_UNQUOTE(JSON_EXTRACT(after_snapshot,'$.code_provenance'))='excel_import')`,
    [r.id, r.id, customer ? 0 : 1, r.id],
  );
  if (source) throw new ApiError(409, "SOURCE_PROTECTED", "Bản ghi đang đối soát với Excel.");
  let previousActive = 0;
  if (mode === "undo") {
    const [[own]] = await c.execute<RowDataPacket[]>(
      "SELECT id FROM erp_operations WHERE target_identity=? AND action=? AND actor_identity=? AND to_revision=? AND state=1 AND JSON_LENGTH(result,'$.draftIds')=0 AND created_at>=DATE_SUB(NOW(3), INTERVAL 10 SECOND) FOR UPDATE",
      [r.id, table + ".trash", actor, r.revision],
    );
    if (!own) throw stale();
    const [[last]] = await c.execute<RowDataPacket[]>(
      "SELECT JSON_UNQUOTE(JSON_EXTRACT(before_snapshot,'$.active')) prior FROM erp_master_versions WHERE entity_type=? AND entity_identity=? AND revision=? AND actor_id=?",
      [customer ? 0 : 1, r.id, r.revision, actor],
    );
    if (!last) throw stale();
    previousActive = Number(last.prior) === 1 ? 1 : 0;
  }
  const refs = customer
    ? [
        "sales_orders",
        "sales_order_versions",
        "sales_line_versions:price_customer_id",
        "legacy_mappings",
        "erp_order_current",
        "erp_customer_month",
        "erp_rebuild_rows",
      ]
    : [
        "erp_report_keys",
        "sales_line_versions",
        "receipt_line_versions",
        "adjustment_line_versions",
        "legacy_mappings",
        "reconciliation_exceptions",
        "erp_stock_balances",
        "erp_rebuild_rows",
        "products",
        "stock_movements",
      ];
  const drafts = customer
    ? [
        "sales_order_versions v JOIN sales_orders o ON o.current_version_id=v.id WHERE v.status=0 AND v.customer_id",
      ]
    : [
        "sales_line_versions l JOIN sales_order_versions v ON l.order_version_id=v.id JOIN sales_orders o ON o.current_version_id=v.id WHERE v.status=0 AND l.sales_item_id",
        "receipt_line_versions l JOIN receipt_versions v ON l.version_id=v.id JOIN stock_receipts o ON o.current_version_id=v.id WHERE v.status=0 AND l.sales_item_id",
        "adjustment_line_versions l JOIN adjustment_versions v ON l.version_id=v.id JOIN stock_adjustments o ON o.current_version_id=v.id WHERE v.status=0 AND l.sales_item_id",
      ];
  const queries = [
    ...refs.map((x) => {
      const [t, k = field] = x.split(":");
      return "EXISTS(SELECT 1 FROM " + t + " WHERE " + k + "=?)";
    }),
    ...drafts.map((x) => "EXISTS(SELECT 1 FROM " + x + "=?)"),
  ];
  if (!customer)
    queries.push(
      "EXISTS(SELECT 1 FROM erp_stock_balances b JOIN erp_aggregate_control a ON a.active_generation_id=b.generation_id WHERE b.on_hand<>0 AND b.sales_item_id=?)",
    );
  const [[counts]] = await c.execute<RowDataPacket[]>(
    "SELECT " + queries.map((x, i) => x + " AS n" + i).join(","),
    queries.map(() => id),
  );
  const flags = queries.map((_, i) => Number(counts["n" + i]));
  if (flags[refs.indexOf("legacy_mappings")] || (!customer && flags[refs.indexOf("products")]))
    throw new ApiError(
      409,
      "PROTECTED_RECORD",
      "Bản ghi đang liên kết với nguồn dữ liệu bên ngoài.",
    );
  const [[price]] = await c.execute<RowDataPacket[]>(
    "SELECT COUNT(*) cells,COALESCE(SUM(generation),0) generations FROM price_cells WHERE " +
      field +
      "=?",
    [id],
  );
  const [[history]] = await c.execute<RowDataPacket[]>(
    "SELECT COUNT(*) total FROM erp_master_versions WHERE " + field + "=?",
    [id],
  );
  const linked =
    mode === "trash" && admin && flags[refs.length] ? await linkedDrafts(c, customer, id) : [];
  const block =
    mode === "purge" && !record.deleted_at
      ? "Chỉ được xóa vĩnh viễn từ Thùng rác."
      : impactBlock(
          mode,
          flags.slice(0, refs.length).some(Boolean) ? 1 : 0,
          flags
            .slice(refs.length + (linked.length ? 1 : 0), refs.length + drafts.length)
            .some(Boolean)
            ? 1
            : 0,
          customer ? 0 : flags[flags.length - 1],
        );
  return {
    r,
    record,
    previousActive,
    linked,
    field,
    table,
    info: {
      ...r,
      name: record.name,
      code: record.code,
      cells: Number(price.cells),
      generations: String(price.generations),
      versions: Number(history.total),
      deleted: !!record.deleted_at,
      block,
    },
  };
}
async function apply(
  c: DB,
  x: Awaited<ReturnType<typeof inspect>>,
  mode: Mode,
  actorId: BusinessId,
  requestKey: string,
) {
  const { r, record, table, field } = x;
  const id = record.id,
    customer = r.kind === "customers",
    revision = r.revision + 1;
  const reason = {
    trash: "Chuyển vào thùng rác",
    restore: "Khôi phục từ thùng rác",
    undo: "Hoàn tác xóa",
    purge: "Xóa vĩnh viễn",
  }[mode];
  if (mode === "purge") {
    for (const t of [
      "customer_prices",
      "customer_price_versions",
      "price_cells",
      "erp_master_versions",
    ])
      await c.execute("DELETE FROM " + t + " WHERE " + field + "=?", [id]);
    await c.execute("DELETE FROM " + table + " WHERE id=?", [id]);
  } else {
    const trash = mode === "trash";
    const by = customer ? ",deleted_by=" + (trash ? "?" : "NULL") : "";
    await c.execute(
      "UPDATE " +
        table +
        " SET active=?,deleted_at=" +
        (trash ? "NOW(3)" : "NULL") +
        by +
        ",revision=revision+1,updated_at=NOW(3) WHERE id=?",
      customer && trash ? [0, actorId, id] : [x.previousActive, id],
    );
    const [[after]] = await c.execute<RowDataPacket[]>("SELECT * FROM " + table + " WHERE id=?", [
      id,
    ]);
    await c.execute(
      "INSERT INTO erp_master_versions(public_id,entity_type,entity_identity," +
        field +
        ",revision,before_snapshot,after_snapshot,actor_id,reason) VALUES(?,?,?,?,?,?,?,?,?)",
      [
        randomUUID(),
        customer ? 0 : 1,
        r.id,
        id,
        revision,
        JSON.stringify(record),
        JSON.stringify(after),
        actorId,
        reason,
      ],
    );
  }
  const op = {
    actorId,
    targetId: r.id as BusinessId,
    action: table + "." + mode,
    fromRevision: r.revision,
    toRevision: revision,
    key: requestKey,
    payloadHash: filterDigest(x.info),
  };
  const operationId = await commitOperation(c, {
    ...op,
    result: {
      id: r.id,
      revision,
      mode,
      draftIds: x.linked.map((d) => d.id),
      cells: x.info.cells,
      versions: x.info.versions,
    },
  });
  await c.execute(
    "UPDATE erp_operations SET reason=?,data_revision=(SELECT data_revision FROM erp_aggregate_control WHERE id=1) WHERE public_id=?",
    [reason, operationId],
  );
  await writeErpAudit(c, { ...op, operationId });
}
export async function changeRecords(
  ctx: EngineContext,
  actor: AuthPrincipal,
  secret: string,
  raw: unknown,
) {
  const { mode, rows, token, cancelDrafts: accepted } = validate(command, raw);
  const permissions = [...new Set(rows.flatMap((r) => [scope(r) + ".delete", scope(r) + ".view"]))];
  return withErpWrite(
    ctx,
    actor,
    permissions[0],
    async (c) => {
      const { actorId, principal, now } = await requireErpTransaction(c);
      checkAccess(mode, !!principal?.fullAccess);
      if (rows.length > 1 && !principal?.fullAccess) throw deny();
      const [[control]] = await c.execute<RowDataPacket[]>(
        "SELECT CAST(data_revision AS CHAR) revision,maintenance_job_id FROM erp_aggregate_control WHERE id=1 FOR UPDATE",
      );
      if (!control || control.maintenance_job_id != null)
        throw new ApiError(409, "ERP_BUSY", "Đang bảo trì dữ liệu ERP. Vui lòng thử lại sau.");
      if (accepted && (!principal?.fullAccess || mode !== "trash" || !token)) throw deny();
      rows.sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));
      const batchKey = filterDigest([
        "delete-request/v2",
        actorId,
        mode,
        rows,
        token ?? null,
        accepted,
      ]);
      const opKey = (i: number) => "records:" + batchKey + ":" + i;
      if (token || mode === "undo") {
        const [[prior]] = await c.execute<RowDataPacket[]>(
          "SELECT state,action,target_identity FROM erp_operations WHERE actor_identity=? AND client_key=? FOR UPDATE",
          [actorId, opKey(0)],
        );
        if (
          prior &&
          Number(prior.state) === 1 &&
          prior.action === scope(rows[0]) + "." + mode &&
          prior.target_identity === rows[0].id
        )
          return { saved: true, replayed: true };
      }
      const selected = [];
      for (const r of rows)
        selected.push(await inspect(c, r, mode, actorId, !!principal?.fullAccess));
      const details = selected.map((x) =>
        principal?.fullAccess ? x.info : { ...x.info, cells: 0, generations: "0", versions: 0 },
      );
      const drafts = distinctDrafts(selected.map((x) => x.linked));
      const backup = mode === "purge" ? await backupStatus(c, now) : null;
      const hold =
        mode === "purge"
          ? backup
            ? recoveryHold
            : "Thiếu bản sao lưu ERP9 mới đã khôi phục và đối chiếu. Xóa vĩnh viễn đang khóa."
          : "";
      const expires = token ? Number(token.split(".")[0]) : now.getTime() + 120000;
      const proof =
        expires +
        "." +
        createHmac("sha256", secret)
          .update(
            JSON.stringify([
              "erp-delete-v2",
              actorId,
              mode,
              details,
              drafts,
              control.revision,
              backup,
              expires,
            ]),
          )
          .digest("hex");
      if (!token && mode !== "undo") return { details, drafts, backup, hold, token: proof };
      if (mode !== "undo" && (proof !== token || now.getTime() >= expires)) throw stale();
      if (details.some((d) => d.block)) throw stale();
      if (hold) throw new ApiError(409, "PURGE_LOCKED", hold);
      if (accepted !== Boolean(drafts.length))
        throw new ApiError(
          409,
          "DRAFT_CONSENT",
          "Xác nhận riêng các phiếu nháp trước khi tiếp tục.",
        );
      for (const draft of drafts) await cancelDraft(c, draft, actorId, secret);
      await c.query("UPDATE erp_aggregate_control SET data_revision=data_revision+1 WHERE id=1");
      for (const [i, x] of selected.entries()) await apply(c, x, mode, actorId, opKey(i));
      return { saved: true };
    },
    { permissions },
  );
}
export async function trashList(ctx: EngineContext, actor: AuthPrincipal, raw: unknown) {
  const {
    page,
    q,
    live,
    from,
    to,
    batch,
    kind,
    actor: deletedBy,
    documents,
  } = validate(
    z.strictObject({
      documents: z.enum(["sales", "receipts"]).optional(),
      kind: z.enum(["customers", "items"]).optional(),
      actor: z.string().trim().max(100).optional(),
      live: z.boolean().default(false),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      batch: z.uuid().optional(),
      page: z.int().min(0).max(100000),
      q: z.string().trim().max(100),
    }),
    raw,
  );
  return withErpWrite(
    ctx,
    actor,
    "customers.view",
    async (c) => {
      const { principal } = await requireErpTransaction(c);
      if (!principal?.fullAccess) throw deny();
      if (documents) {
        if (live || batch || kind) throw stale();
        const sale = documents === "sales";
        const source = sale
          ? "sales_orders h JOIN sales_order_versions v ON v.id=h.current_version_id AND v.order_id=h.id"
          : "stock_receipts h JOIN receipt_versions v ON v.id=h.current_version_id AND v.receipt_id=h.id";
        const where = [
          sale ? "(v.status IN (0,2) OR (v.status=1 AND v.visible=0))" : "v.status IN (0,2)",
          "LOCATE(LOWER(?),LOWER(h.code))>0",
        ];
        const args = [q];
        if (deletedBy) {
          where.push("LOCATE(LOWER(?),LOWER(u.display_name))>0");
          args.push(deletedBy);
        }
        if (from) {
          where.push("v.created_at>=?");
          args.push(from);
        }
        if (to) {
          where.push("v.created_at<DATE_ADD(?,INTERVAL 1 DAY)");
          args.push(to);
        }
        const [docs] = await c.execute<RowDataPacket[]>(
          `SELECT h.public_id id,h.code,h.revision,
          CASE v.status WHEN 0 THEN 'draft' WHEN 2 THEN 'void' ELSE 'archived' END state,
          DATE_FORMAT(v.created_at,'%d/%m/%Y %H:%i') stamp,u.display_name actor
          FROM ${source} LEFT JOIN users u ON u.id=v.actor_id WHERE ${where.join(" AND ")}
          ORDER BY v.created_at DESC,h.id DESC LIMIT 26 OFFSET ${page * 25}`,
          args,
        );
        return { rows: [], documents: docs.slice(0, 25), more: docs.length > 25 };
      }
      const [history] = await c.execute<RowDataPacket[]>(
        `SELECT o.public_id id,o.action,LEFT(o.target_identity,8) target,u.display_name actor,DATE_FORMAT(o.created_at,'%d/%m/%Y %H:%i') stamp FROM erp_operations o LEFT JOIN users u ON o.actor_id=u.id WHERE o.state=1 AND o.action IN ('customers.trash','customers.restore','customers.undo','customers.purge','sales_items.trash','sales_items.restore','sales_items.undo','sales_items.purge') ORDER BY o.id DESC LIMIT 25`,
      );
      const [batches] = await c.execute<RowDataPacket[]>(
        `SELECT public_id id,action,DATE_FORMAT(created_at,'%d/%m/%Y %H:%i') stamp,JSON_LENGTH(result,'$.ids') total FROM erp_operations WHERE state=1 AND action IN ('sheet.customers','sheet.items') AND JSON_LENGTH(result,'$.ids')>0 ORDER BY id DESC LIMIT 50`,
      );
      const values: string[] = [q];
      let extra = "";
      if (kind) {
        extra += " AND kind=?";
        values.push(kind);
      }
      if (deletedBy) {
        if (live) throw stale();
        extra +=
          " AND EXISTS(SELECT 1 FROM erp_operations o JOIN users u ON u.id=o.actor_id WHERE o.target_identity=d.id AND o.state=1 AND o.to_revision=d.revision AND o.action=IF(d.kind='customers','customers.trash','sales_items.trash') AND LOCATE(LOWER(?),LOWER(u.display_name))>0)";
        values.push(deletedBy);
      }
      if (from) {
        extra += " AND stamp>=?";
        values.push(from);
      }
      if (to) {
        extra += " AND stamp<DATE_ADD(?,INTERVAL 1 DAY)";
        values.push(to);
      }
      if (batch) {
        const [[sheet]] = await c.execute<RowDataPacket[]>(
          "SELECT action,CAST(result AS CHAR) payload FROM erp_operations WHERE public_id=? AND state=1 AND action IN ('sheet.customers','sheet.items')",
          [batch],
        );
        if (!sheet?.payload) throw stale();
        const ids = z.array(z.guid()).min(1).parse(JSON.parse(sheet.payload).ids);
        extra += " AND kind=? AND id IN (" + ids.map(() => "?").join(",") + ")";
        values.push(sheet.action === "sheet.items" ? "items" : "customers", ...ids);
      }
      const when = live ? "created_at" : "deleted_at",
        condition = live ? "IS NULL" : "IS NOT NULL";
      const [rows] = await c.execute<RowDataPacket[]>(
        `SELECT kind,id,code,name,revision,DATE_FORMAT(stamp,'%d/%m/%Y %H:%i') deleted FROM (
SELECT 'customers' kind,CONVERT(id USING utf8mb4) COLLATE utf8mb4_bin id,code,CONVERT(name USING utf8mb4) COLLATE utf8mb4_unicode_ci name,revision,${when} stamp FROM customers WHERE deleted_at ${condition} AND code_provenance='erp_native'
UNION ALL SELECT 'items',public_id,code,name,revision,${when} FROM sales_items WHERE deleted_at ${condition} AND legacy_identity IS NULL AND archived_at IS NULL
) d WHERE LOCATE(LOWER(?),LOWER(CONCAT_WS(' ',name,code)))>0 ${extra} ORDER BY stamp DESC,kind,id LIMIT 26 OFFSET ${page * 25}`,
        values,
      );
      return {
        rows: rows.slice(0, 25).map((r) => ({ ...r, revision: Number(r.revision) })),
        more: rows.length > 25,
        batches,
        history,
      };
    },
    { permissions: ["sales_items.view"] },
  );
}
