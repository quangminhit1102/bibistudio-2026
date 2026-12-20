import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import {
  calculateMoney,
  formatDecimal,
  multiplyDecimal,
  parseDecimal,
  LINE_AMOUNT,
  QUANTITY_PRICE,
} from "../decimal";
import { applySaleCommand, checkLineage } from "../transitions";
import { requireErpPermission } from "../transaction";
import { readScope, filterDigest } from "../read/context";
import {
  active,
  customers,
  items,
  marks,
  missing,
  invalid,
  quotes,
  verify,
  type Proof,
  type Quote,
} from "./quotes";
import { type Command } from "./contracts";
import { load, conflict, json, snapshot, totals, type RecordData } from "./read";
import type { BusinessId, EngineContext } from "../contracts";
import type { AuthPrincipal } from "../../auth/service";

type Settings = Proof & { company: string };
const units = (s: unknown) => parseDecimal(String(s), QUANTITY_PRICE);
const uniq = (ids: (string | null)[]) => [...new Set(ids.filter((id): id is string => !!id))];
const stockSpec = { scale: 4, precision: 38 };

async function reportKeys(c: PoolConnection, products: RowDataPacket[], write: boolean) {
  const result = new Map<string, string>();
  if (!products.length) return result;
  const ids = products.map((r) => r.id);
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT id,sales_item_id,raw_identity FROM erp_report_keys WHERE sales_item_id IN (${marks(ids)}) ORDER BY id ${write ? "LOCK IN SHARE MODE" : ""}`,
    ids,
  );
  const missingKeys = [];
  for (const p of products) {
    const keys = rows.filter((k) => k.sales_item_id === p.id);
    const raw = "native:" + p.public_id;
    const selected = keys.length === 1 ? keys[0] : keys.find((k) => k.raw_identity === raw);
    if (selected) result.set(p.id, selected.id);
    else missingKeys.push([randomUUID(), raw, p.id]);
  }
  if (write && missingKeys.length) {
    await c.query("INSERT INTO erp_report_keys(public_id,raw_identity,sales_item_id) VALUES ?", [
      missingKeys,
    ]);
    const [added] = await c.execute<RowDataPacket[]>(
      `SELECT id,sales_item_id FROM erp_report_keys WHERE public_id IN (${marks(missingKeys)})`,
      missingKeys.map((k) => k[0]),
    );
    for (const key of added) result.set(key.sales_item_id, key.id);
  }
  return result;
}

async function impact(
  c: PoolConnection,
  products: RowDataPacket[],
  before: RecordData | undefined,
  oldLines: RecordData[],
  after: RecordData,
  lines: RecordData[],
  write: boolean,
) {
  if (!products.length) return [];
  const [balances] = await c.execute<RowDataPacket[]>(
    `SELECT b.sales_item_id,b.on_hand FROM erp_stock_balances b JOIN erp_aggregate_control a ON a.id=1 AND a.active_generation_id=b.generation_id WHERE b.sales_item_id IN (${marks(products)}) ORDER BY b.sales_item_id ${write ? "FOR UPDATE" : ""}`,
    products.map((p) => p.id),
  );
  const effective = (v?: RecordData) => Number(v?.status) === 1 && Number(v?.visible) === 1;
  return products.map((p) => {
    const sum = (rows: RecordData[]) =>
      rows.reduce((s, l) => (l.sales_item_id === p.id ? s + units(l.qty) : s), 0n);
    const current = parseDecimal(
      balances.find((b) => b.sales_item_id === p.id)?.on_hand ?? "0",
      stockSpec,
    );
    const demand = sum(lines);
    const delta = (effective(before) ? sum(oldLines) : 0n) - (effective(after) ? demand : 0n);
    const remaining = current + delta;
    const potential = Number(after.status) === 0 ? current - demand : remaining;
    return {
      itemId: p.public_id,
      name: p.name,
      before: formatDecimal(current, 4),
      after: formatDecimal(remaining, 4),
      delta: formatDecimal(delta, 4),
      demand: formatDecimal(demand, 4),
      short: potential < 0n,
      requiresOverride: remaining < 0n && delta !== 0n,
    };
  });
}

export async function prepare(
  c: PoolConnection,
  command: Command,
  settings: Settings,
  write: boolean,
) {
  const { action } = command;
  const grant = async (code: string) => {
    if (write) await requireErpPermission(c, code);
    else readScope(c, code);
  };
  await grant("sales.view");
  await grant("sales." + action);
  const clone = action === "clone";
  const existing =
    action === "create"
      ? undefined
      : await load(c, command.id, clone ? command.revision : undefined, write);
  const { old, header, lines: previous = [] } = existing ?? {};
  if (existing && "revision" in command) {
    if (String(header!.revision) !== String(command.revision)) {
      if (!clone) throw conflict();
      await grant("sales.history");
    }
    if (!clone && Number(old!.status) === 2) throw conflict();
    if (action === "confirm" && Number(old!.status) !== 0) throw conflict();
    if (
      (action === "hide" || action === "unhide") &&
      (Number(old!.status) !== 1 || Number(old!.visible) !== Number(action === "hide"))
    )
      throw conflict();
    await checkLineage(c, "sale", header!, old!, previous);
  }
  const form = "form" in command ? command.form : undefined;
  const date = form
    ? new Date(form.day + "T00:00:00+07:00")
    : new Date(old!.occurred_at.replace(" ", "T") + "Z");
  const catalog = await items(
    c,
    uniq([...previous.map((l) => l.itemId), ...(form?.lines.map((l) => l.itemId) ?? [])]),
    write,
  );
  const products = [...catalog.values()];
  const sourceById = new Map(previous.map((l) => [l.public_id, l]));
  const status =
    action === "void" ? 2 : action === "confirm" ? 1 : clone ? 0 : Number(old?.status ?? 0);
  const visible =
    clone || action === "unhide" ? 1 : action === "hide" ? 0 : Number(old?.visible ?? 1);
  const original = old && json(old.customer_snapshot);
  const keep = new Set<string>();
  const inputs = form?.lines.map((l, i) => {
    const source = "source" in l ? sourceById.get(l.source) : undefined;
    if ("source" in l) {
      if (!source || source.itemId !== l.itemId || keep.has(l.source)) throw invalid();
      keep.add(l.source);
    }
    const proof = "quote" in l ? verify(settings, l.quote, l.itemId) : undefined;
    const price = proof?.price ?? ("price" in l ? l.price : source?.unit_price);
    return { l, source, proof, price, index: i };
  });
  const same =
    !!old &&
    !clone &&
    !!form &&
    old.customer_id === form.customerId &&
    previous.length === inputs!.length &&
    inputs!.every(
      ({ l, source, index }) => source === previous[index] && units(l.qty) === units(source!.qty),
    );
  const legacy = old?.legacy_stored_subtotal != null;
  const changeBasis = legacy && !same && action === "edit";
  if (write && changeBasis && "acceptBasis" in command && !command.acceptBasis)
    throw new ApiError(409, "BASIS_CHANGE", "Xác nhận thay đổi cơ sở tính hai báo cáo Excel.");
  const customerId = form ? form.customerId : old!.customer_id;
  const checked = inputs?.map((r) => r.proof).filter((q): q is Quote => !!q) ?? [];
  if (form && !same) {
    for (const { source } of inputs!) {
      const q = source && json(source.quote_snapshot);
      if (q?.itemId && q?.customerId && Number(source!.price_source) !== 3) checked.push(q);
    }
  }
  if (action === "confirm") {
    if (!previous.length || previous.some((l) => !l.itemId || units(l.unit_price) <= 0n))
      throw new ApiError(
        422,
        "POSITIVE_PRICE_REQUIRED",
        "Phiếu bán mới cần sản phẩm và đơn giá dương.",
      );
    for (const l of previous) {
      const q = json(l.quote_snapshot);
      if (q?.itemId && q?.customerId && Number(l.price_source) !== 3) checked.push(q);
      active(catalog.get(l.itemId)!);
    }
  }
  const people = await customers(c, uniq([customerId, ...checked.map((q) => q.customerId)]), write);
  const customer = people.get(customerId);
  if ((form && !(same && legacy)) || action === "confirm") {
    if (!customer) throw missing();
    if ((form ? form.customerRevision : original?.revision) !== customer.revision)
      throw new ApiError(
        409,
        "CUSTOMER_REVISION",
        "Khách hàng đã thay đổi. Hãy chọn lại khách và kiểm tra VAT.",
      );
  }
  if (
    form &&
    Number(form.vat) !==
      Number(
        old && !clone && customerId === old.customer_id
          ? old.vat_enabled
          : (customer?.vat_enabled ?? 0),
      )
  )
    await grant("sales.vat_toggle");
  if (inputs?.some(({ l }) => "price" in l)) await grant("sales.price_override");
  if (checked.length && !("keepPrices" in command && command.keepPrices)) {
    const changed: RecordData[] = [];
    for (const id of uniq(checked.map((q) => q.customerId))) {
      const group = checked.filter((q) => q.customerId === id);
      const owner = people.get(id);
      const current = owner
        ? await quotes(
            c,
            owner,
            group.map((q) => catalog.get(q.itemId)!),
          )
        : [];
      group.forEach((q, i) => {
        const now = current[i];
        if (
          !now ||
          now.source !== q.source ||
          now.customerRevision !== q.customerRevision ||
          now.itemRevision !== q.itemRevision ||
          now.defaultRevision !== q.defaultRevision ||
          now.cellGeneration !== q.cellGeneration ||
          units(now.price) !== units(q.price)
        )
          changed.push({
            itemId: q.itemId,
            name: catalog.get(q.itemId)!.name,
            old: q.price,
            current: now?.price ?? null,
          });
      });
    }
    if (changed.length)
      throw new ApiError(
        409,
        "PRICE_CHANGED",
        "Báo giá đã thay đổi. Giữ giá đã chụp hoặc áp lại giá.",
        changed,
      );
  }
  let version: RecordData, lines: RecordData[];
  if (!form || same) {
    if (!old) throw conflict();
    const { id: _, ...copy } = old;
    version = copy;
    lines = previous.map(({ id: _, itemId: __, ...l }) => l);
  } else {
    if (!customer) throw missing();
    if (inputs!.some((r) => !r.l.itemId || units(r.price) <= 0n))
      throw new ApiError(
        422,
        "POSITIVE_PRICE_REQUIRED",
        "Chọn SKU và giá dương cho tất cả các dòng Excel trước khi tạo phiếu mới.",
      );
    const keys = await reportKeys(
      c,
      uniq(inputs!.map((r) => r.l.itemId)).map((id) => catalog.get(id)!),
      write,
    );
    const money = calculateMoney(
      inputs!.map(({ l, price }) => ({ qty: l.qty, unitPrice: price })),
      form.vat,
    );
    lines = inputs!.map(({ l, source, proof, price, index }) => {
      const item = catalog.get(l.itemId!)!;
      active(item);
      return {
        line_no: index + 1,
        sales_item_id: item.id,
        report_key_id: source?.report_key_id ?? keys.get(item.id),
        stock_policy: 0,
        qty: l.qty,
        unit_price: price,
        line_total: multiplyDecimal(l.qty, price, QUANTITY_PRICE, LINE_AMOUNT),
        name_snapshot: source?.name_snapshot ?? item.name,
        barcode_snapshot: source ? source.barcode_snapshot : item.barcode,
        unit_snapshot: source ? source.unit_snapshot : item.unit,
        field_provenance: {
          source: source ? "snapshot" : "native",
          revision: item.revision,
          sourceLine: source?.public_id ?? null,
        },
        price_source: source?.price_source ?? (proof ? (proof.source === "default" ? 0 : 1) : 3),
        price_customer_id: source ? source.price_customer_id : (proof?.customerId ?? customerId),
        default_revision: source
          ? source.default_revision
          : (proof?.defaultRevision ?? item.default_revision),
        cell_generation: source ? source.cell_generation : (proof?.cellGeneration ?? null),
        quote_snapshot: source ? source.quote_snapshot : { ...proof, actor: settings.actor },
      };
    });
    version = {
      customer_id: customerId,
      customer_snapshot: { name: customer.name, code: customer.code, revision: customer.revision },
      line_subtotal: money.subtotal,
      customer_subtotal: money.subtotal,
      discrepancy: "0",
      calc_mode: 0,
      calculation_version: "exact-v1",
      field_provenance: {
        source: "native",
        sourceVersion: old?.public_id ?? null,
        oldCustomerSubtotal: old?.customer_subtotal ?? null,
        oldLineSubtotal: old?.line_subtotal ?? null,
        approval: old?.approval_ref ?? null,
        changeBasis,
      },
      company_header: old?.company_header ?? { name: settings.company },
      template_version: old?.template_version ?? "A4-v1",
    };
  }
  if (form) {
    if (same && legacy) {
      const fields = json(version.field_provenance);
      if (form.address !== (version.address_snapshot ?? ""))
        fields.address = { value: form.address, inferred: false };
      if (Number(form.vat) !== Number(version.vat_enabled))
        fields.vatEnabled = { value: form.vat, inferred: false };
      version.field_provenance = fields;
    }
    if (same && customer) version.customer_snapshot = { ...original, revision: customer.revision };
    Object.assign(version, {
      address_snapshot: form.address,
      notes: form.notes,
      vat_enabled: Number(form.vat),
      occurred_at: date,
    });
    form.lines.forEach((l, i) => {
      if (same && legacy) {
        const fields = json(lines[i].field_provenance);
        if (l.name !== undefined && l.name !== lines[i].name_snapshot)
          fields.name = { value: l.name, inferred: false };
        if (l.unit !== undefined && l.unit !== lines[i].unit_snapshot)
          fields.unit = { value: l.unit, inferred: false };
        lines[i].field_provenance = fields;
      }
      if (l.name !== undefined) lines[i].name_snapshot = l.name;
      if (l.barcode !== undefined) lines[i].barcode_snapshot = l.barcode;
      if (l.unit !== undefined) lines[i].unit_snapshot = l.unit;
    });
  }
  Object.assign(version, { status, visible });
  if (form || !version.amount_in_words)
    Object.assign(
      version,
      totals(String(version.line_subtotal), Number(version.vat_enabled) === 1),
    );
  const before = clone ? undefined : old,
    oldLines = clone ? [] : previous;
  const stock = await impact(c, products, before, oldLines, version, lines, write);
  if (write && stock.some((s) => s.requiresOverride)) {
    if (!command.allowNegative)
      throw new ApiError(
        409,
        "STOCK_CONFLICT",
        "Tồn kho không đủ. Kiểm tra và xác nhận lại.",
        stock.filter((s) => s.requiresOverride),
      );
    await grant("stock.override");
  }
  return {
    date,
    version,
    lines,
    old: before,
    header: clone ? undefined : header,
    oldLines,
    cloneFrom: clone ? header?.id : undefined,
    preview: {
      ...snapshot(
        { ...version, code: clone ? null : header?.code },
        lines.map((l) => ({
          ...l,
          itemId: products.find((p) => p.id === l.sales_item_id)?.public_id,
        })),
      ),
      stock,
      changeBasis,
      previousCustomer: old?.customer_subtotal,
      previousLines: old?.line_subtotal,
    },
  };
}

export async function save(
  ctx: EngineContext,
  actor: AuthPrincipal,
  cmd: Command,
  settings: Settings,
) {
  const fresh = cmd.action === "create" || cmd.action === "clone";
  // Stable public identity across retries, scoped to actor and client UUID.
  const digest = filterDigest(["sale/v1", settings.actor, cmd.key]);
  const id = (
    fresh
      ? [
          digest.slice(0, 8),
          digest.slice(8, 12),
          "4" + digest.slice(13, 16),
          "8" + digest.slice(17, 20),
          digest.slice(20, 32),
        ].join("-")
      : cmd.id
  ) as BusinessId;
  const result = await applySaleCommand(
    ctx,
    actor,
    {
      kind: "sale",
      action: cmd.action,
      key: cmd.key,
      documentId: id,
      expectedRevision: fresh ? 0 : cmd.revision,
      payloadHash: filterDigest(cmd),
      reason: cmd.reason,
    },
    (c) => prepare(c, cmd, settings, true),
  );
  return { id, revision: result.revision };
}
