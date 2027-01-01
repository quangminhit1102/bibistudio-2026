import { businessSettings } from "../settings";
import { issuedBySku, saleDelta } from "../stock-floor";
import { manualJoin } from "../pricing";
import { totals } from "./words";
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
import { applySaleCommand, checkLineage, salePermission } from "../transitions";
import { requireErpTransaction, requireErpPermission } from "../transaction";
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
import { businessDay, load, conflict, json, snapshot, type RecordData } from "./read";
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
  projected?: Map<string, bigint>,
) {
  if (!products.length) return [];
  const [balances] = await c.execute<RowDataPacket[]>(
    `SELECT b.sales_item_id,b.on_hand FROM erp_stock_balances b JOIN erp_aggregate_control a ON a.id=1 AND a.active_generation_id=b.generation_id WHERE b.sales_item_id IN (${marks(products)}) ORDER BY b.sales_item_id ${write ? "FOR UPDATE" : ""}`,
    products.map((p) => p.id),
  );
  const effective = (v?: RecordData) => Number(v?.status) === 1 && Number(v?.visible) === 1;
  const issued = await issuedBySku(c, before?.order_id);
  return products.map((p) => {
    const sum = (rows: RecordData[]) =>
      rows.reduce((s, l) => (l.sales_item_id === p.id ? s + units(l.qty) : s), 0n);
    const current =
      projected?.get(p.id) ??
      parseDecimal(balances.find((b) => b.sales_item_id === p.id)?.on_hand ?? "0", stockSpec);
    const demand = sum(lines);
    const previous = effective(before) ? sum(oldLines) : 0n;
    const next = effective(after) ? demand : 0n;
    const { delta, shortage } = saleDelta(current, previous, next, issued.get(String(p.id)) ?? 0n);
    const remaining = current + delta;
    projected?.set(p.id, remaining);
    const missing = Number(after.status) === 0 && demand > current ? demand - current : shortage;
    return {
      itemId: p.public_id,
      name: p.name,
      before: formatDecimal(current, 4),
      after: formatDecimal(remaining, 4),
      delta: formatDecimal(delta, 4),
      demand: formatDecimal(demand, 4),
      short: missing > 0n,
      shortage: formatDecimal(missing, 4),
      requiresOverride: next > previous && next - previous > current,
    };
  });
}

export async function prepare(
  c: PoolConnection,
  command: Command,
  settings: Settings,
  write: boolean,
  projected?: Map<string, bigint>,
) {
  return prepareSale(c, command, settings, write, projected);
}

// The cache is built and consumed by this call only. No quote survives a
// transaction boundary. All submitted prices, even overrides, are checked for X.
export async function prepareWorkbookDrafts(
  c: import("../transaction").AuthorizedErpTransaction,
  commands: Command[],
  settings: Settings,
) {
  await requireErpPermission(c, "sales.view");
  await requireErpPermission(c, "sales.create");
  const pairs = new Map<string, Set<string>>();
  for (const cmd of commands) {
    if (cmd.action !== "create" || cmd.confirmNow || !cmd.form.customerId) throw invalid();
    const ids = pairs.get(cmd.form.customerId) ?? new Set<string>();
    for (const line of cmd.form.lines) {
      if (!line.itemId) throw invalid();
      ids.add(line.itemId);
    }
    pairs.set(cmd.form.customerId, ids);
  }
  const catalog = await items(c, uniq([...pairs.values()].flatMap((ids) => [...ids])), true);
  const people = await customers(c, [...pairs.keys()], true);
  const prices = new Map<string, Quote>();
  for (const [customerId, ids] of pairs) {
    const customer = people.get(customerId);
    if (!customer) throw missing();
    const resolved = await quotes(
      c,
      customer,
      [...ids].map((id) => catalog.get(id)!),
    );
    for (const quote of resolved) {
      if (quote.source === "manual")
        throw new ApiError(
          409,
          "ITEM_NOT_FOR_SALE",
          "Không bán cho khách này: " + catalog.get(quote.itemId)!.name,
        );
      prices.set(customerId + ":" + quote.itemId, quote);
    }
  }
  const keys = await reportKeys(c, [...catalog.values()], true);
  const prepared = [];
  for (const cmd of commands) {
    const posting = await prepareSale(c, cmd, settings, true, undefined, {
      catalog,
      people,
      prices,
      keys,
    });
    const { permissions } = await requireErpTransaction(c);
    prepared.push({ posting, permissions });
  }
  return prepared;
}

async function prepareSale(
  c: PoolConnection,
  command: Command,
  settings: Settings,
  write: boolean,
  projected?: Map<string, bigint>,
  batch?: {
    catalog: Map<string, RowDataPacket>;
    people: Map<string, RowDataPacket>;
    prices: Map<string, Quote>;
    keys: Map<string, string>;
  },
) {
  const { action } = command;
  const grant = async (code: string) => {
    if (write) await requireErpPermission(c, code);
    else readScope(c, code);
  };
  await grant("sales.view");
  await grant(salePermission(action));
  const confirmNow = action === "create" && command.confirmNow;
  if (confirmNow) await grant("sales.confirm");
  const clone = action === "clone";
  const existing =
    action === "create"
      ? undefined
      : await load(c, command.id, clone ? command.revision : undefined, write);
  const { old, header, lines: previous = [] } = existing ?? {};
  let restoredStatus: number | undefined;
  if (existing && "revision" in command) {
    if (String(header!.revision) !== String(command.revision)) {
      if (!clone) throw conflict();
      await grant("sales.history");
    }
    if (action === "unvoid") {
      if (Number(old!.status) !== 2) throw conflict();
      // Trust only the exact previous version linked by this cancellation, never a client-supplied status.
      const [[prior]] = await c.execute<RowDataPacket[]>(
        `SELECT v.status FROM erp_operations op JOIN sales_order_versions v ON v.id=op.from_order_version_id
        WHERE op.id=? AND op.action='void' AND op.state=1 AND op.to_order_version_id=?
        AND v.order_id=? AND v.revision=? AND v.status IN (0,1)`,
        [old!.operation_id, old!.id, header!.id, command.revision - 1],
      );
      if (!prior)
        throw new ApiError(
          409,
          "NO_PREVIOUS_STATUS",
          "Không có phiên bản trước khi hủy để khôi phục phiếu này.",
        );
      restoredStatus = Number(prior.status);
      if (restoredStatus === 1) await grant("sales.confirm");
    } else if (!clone && Number(old!.status) === 2) throw conflict();
    if (action === "confirm" && Number(old!.status) !== 0) throw conflict();
    if (
      (action === "hide" || action === "unhide") &&
      (Number(old!.status) !== 1 || Number(old!.visible) !== Number(action === "hide"))
    )
      throw conflict();
    await checkLineage(c, "sale", header!, old!, previous);
  }
  const form = "form" in command ? command.form : undefined;
  const previousRate =
    json(old?.field_provenance)?.orderVatPercent ?? Math.round(Number(old?.vat_rate ?? 0.08) * 100);
  const date =
    form && (action !== "edit" || businessDay(old!.occurred_at) !== form.day)
      ? new Date(form.day + "T00:00:00+07:00")
      : new Date(old!.occurred_at.replace(" ", "T") + "Z");
  const catalog =
    batch?.catalog ??
    (await items(
      c,
      uniq([...previous.map((l) => l.itemId), ...(form?.lines.map((l) => l.itemId) ?? [])]),
      write,
    ));
  const products =
    batch && form
      ? uniq(form.lines.map((l) => l.itemId)).map((id) => catalog.get(id)!)
      : [...catalog.values()];
  const sourceById = new Map(previous.map((l) => [l.public_id, l]));
  const status =
    restoredStatus ??
    (action === "void"
      ? 2
      : action === "confirm" || confirmNow
        ? 1
        : clone
          ? 0
          : Number(old?.status ?? 0));
  const visible =
    clone || action === "unhide" ? 1 : action === "hide" ? 0 : Number(old?.visible ?? 1);
  const original = old && json(old.customer_snapshot);
  const keep = new Set<string>();
  const inputs = form?.lines.map((l, i) => {
    const priorId = "source" in l ? l.source : l.copiedFrom;
    const copied = priorId ? sourceById.get(priorId) : undefined;
    if (priorId) {
      if (!copied || copied.itemId !== l.itemId || keep.has(priorId)) throw invalid();
      keep.add(priorId);
    }
    // Repricing keeps the copied description, never the prior price evidence.
    const source = "source" in l ? copied : undefined;
    const proof = "quote" in l ? verify(settings, l.quote, l.itemId) : undefined;
    const price = proof?.price ?? ("price" in l ? l.price : source?.unit_price);
    return { l, copied, source, proof, price, index: i };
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
  const people =
    batch?.people ??
    (await customers(c, uniq([customerId, ...checked.map((q) => q.customerId)]), write));
  const customer = people.get(customerId);
  // Restore the original amounts and VAT, but never bypass a current X or reactivate deleted masters.
  if (restoredStatus === 1) {
    if (!customer) throw missing();
    for (const l of previous) {
      if (!l.itemId) throw missing();
      active(catalog.get(l.itemId)!);
    }
  }
  const configRate = !old && !batch && form ? await businessSettings(c) : undefined;
  if (configRate?.revision && form?.vatRate != null && form.vatRate !== configRate.rate)
    throw new ApiError(409, "VAT_CHANGED", "Thuế suất đã thay đổi. Hãy chọn lại khách hàng.");
  const baselineRate =
    old && !clone && (!form || form.customerId === old.customer_id)
      ? previousRate
      : configRate?.revision
        ? configRate.rate
        : Number(customer?.vat_enabled) === 1
          ? Number(customer?.vat_rate ?? 10)
          : 10;
  const rate = form?.vatRate ?? baselineRate;
  if (form && rate !== baselineRate) await grant("sales.vat_toggle");
  const retainCustomer = same && legacy && form?.customerRevision == null;
  if ((form && !retainCustomer) || action === "confirm") {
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
  // Recheck the destination pair even for retained quotes, clones and changed customers.
  if (!batch && customerId && (action === "confirm" || restoredStatus === 1 || inputs)) {
    const ids = uniq(inputs?.map(({ l }) => l.itemId) ?? previous.map((l) => l.itemId));
    if (ids.length) {
      const [blocked] = await c.execute<RowDataPacket[]>(
        `SELECT s.name FROM price_cells pc JOIN sales_items s ON s.id=pc.sales_item_id ${manualJoin}
         WHERE pc.customer_id=? AND s.public_id IN (${marks(ids)}) AND manual.id IS NOT NULL`,
        [customerId, ...ids],
      );
      if (blocked.length)
        throw new ApiError(409, "ITEM_NOT_FOR_SALE", "Không bán cho khách này: " + blocked[0].name);
    }
  }
  if (checked.length && !("keepPrices" in command && command.keepPrices)) {
    const changed: RecordData[] = [];
    for (const id of uniq(checked.map((q) => q.customerId))) {
      const group = checked.filter((q) => q.customerId === id);
      const owner = people.get(id);
      const current = batch
        ? group.map((q) => batch.prices.get(id + ":" + q.itemId))
        : owner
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
    const keys =
      batch?.keys ??
      (await reportKeys(
        c,
        uniq(inputs!.map((r) => r.l.itemId)).map((id) => catalog.get(id)!),
        write,
      ));
    const money = calculateMoney(
      inputs!.map(({ l, price }) => ({ qty: l.qty, unitPrice: price })),
      form.vat,
      rate,
    );
    lines = inputs!.map(({ l, copied, source, proof, price, index }) => {
      const item = catalog.get(l.itemId!)!;
      active(item);
      const evidence = json(copied?.field_provenance);
      return {
        line_no: index + 1,
        sales_item_id: item.id,
        report_key_id: copied?.report_key_id ?? keys.get(item.id),
        stock_policy: 0,
        qty: l.qty,
        unit_price: price,
        line_total: multiplyDecimal(l.qty, price, QUANTITY_PRICE, LINE_AMOUNT),
        name_snapshot: copied?.name_snapshot ?? item.name,
        barcode_snapshot: copied ? copied.barcode_snapshot : item.barcode,
        unit_snapshot: copied ? copied.unit_snapshot : item.unit,
        field_provenance: {
          source: copied ? "snapshot" : "native",
          itemType: copied ? evidence?.itemType : (item.itemType ?? undefined),
          revision: item.revision,
          sourceLine: copied?.public_id ?? null,
          name: evidence?.name,
          unit: evidence?.unit,
          barcode:
            evidence?.barcode ??
            (copied?.raw_key && copied.barcode_snapshot
              ? { value: copied.barcode_snapshot, inferred: true }
              : undefined),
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
    const evidence = json(old?.field_provenance);
    version = {
      customer_id: customerId,
      line_subtotal: money.subtotal,
      customer_subtotal: money.subtotal,
      discrepancy: "0",
      calc_mode: 0,
      calculation_version: "exact-v1",
      field_provenance: {
        source: "native",
        sourceVersion: old?.public_id ?? null,
        address: evidence?.address,
        vatEnabled: evidence?.vatEnabled,
        companyHeader: evidence?.companyHeader,
        template: evidence?.template,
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
    const fields = json(version.field_provenance);
    const switched = customerId !== old?.customer_id;
    if (fields.address && (switched || form.address !== (old?.address_snapshot ?? "")))
      fields.address = { value: form.address, inferred: false };
    if (fields.vatEnabled && (switched || Number(form.vat) !== Number(old?.vat_enabled)))
      fields.vatEnabled = { value: form.vat, inferred: false };
    if (!retainCustomer && customer) {
      version.customer_snapshot = {
        kind: customer.kind,
        name: customer.name,
        code: customer.code,
        revision: customer.revision,
      };
      if (fields.customerName) fields.customerName = { value: customer.name, inferred: false };
    }
    // Schema 009 fixes vat_rate at 8%. Keep the effective percentage in the immutable version snapshot.
    if (form.invoice) fields.billing = form.invoice;
    else if (switched) delete fields.billing;
    fields.orderVatPercent = rate;
    version.field_provenance = fields;
    Object.assign(version, {
      address_snapshot: form.address,
      notes: form.notes,
      vat_enabled: Number(form.vat),
      occurred_at: date,
    });
    form.lines.forEach((l, i) => {
      const line = lines[i];
      const fields = json(line.field_provenance);
      for (const key of ["name", "unit", "barcode"] as const) {
        const value = l[key];
        const column = key + "_snapshot";
        if (value === undefined || value === (line[column] ?? "")) continue;
        fields[key] = { value, inferred: false };
        line[column] = value;
      }
      line.field_provenance = fields;
    });
  }
  Object.assign(version, { status, visible });
  if (
    (form && (!same || rate !== previousRate || Number(form.vat) !== Number(old?.vat_enabled))) ||
    !version.amount_in_words ||
    !version.words_rule_version
  )
    Object.assign(
      version,
      totals(String(version.line_subtotal), Number(version.vat_enabled) === 1, rate, !!form),
    );
  const before = clone ? undefined : old,
    oldLines = clone ? [] : previous;
  const stock = batch
    ? []
    : await impact(c, products, before, oldLines, version, lines, write, projected);
  const deficits = stock.filter((s) => s.requiresOverride);
  const expectedNegatives = deficits
    .map(({ itemId, before, after, shortage }) => ({ itemId, before, after, shortage }))
    .sort((a, b) => a.itemId.localeCompare(b.itemId));
  const negativeReview = deficits.length ? filterDigest(expectedNegatives) : undefined;
  if (write && (negativeReview || command.negativeReview)) {
    if (!command.allowNegative || command.negativeReview !== negativeReview)
      throw new ApiError(
        409,
        "STOCK_CONFLICT",
        "Tồn kho không đủ. Kiểm tra và xác nhận lại.",
        deficits,
      );
  }
  return {
    date,
    version,
    lines,
    old: before,
    header: clone ? undefined : header,
    oldLines,
    cloneFrom: clone ? header?.id : undefined,
    allowNegative: command.allowNegative && !!negativeReview,
    expectedNegatives,
    preview: {
      ...snapshot(
        { ...version, code: clone ? null : header?.code },
        lines.map((l) => ({
          ...l,
          itemId: products.find((p) => p.id === l.sales_item_id)?.public_id,
        })),
      ),
      stock,
      negativeReview,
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
