import { createHash } from "node:crypto";
import type { Id } from "../contracts";
import {
  parseDecimal,
  parseNativePrice,
  QUANTITY_PRICE,
  SUBTOTAL,
  LINE_AMOUNT,
  multiplyDecimal,
  addDecimal,
} from "../decimal";
import { IMPORT_LIMITS } from "./contracts";
import type {
  Workbook,
  MappingApproval,
  MappedWorkbook,
  SourceRef,
  LegacyCustomerId,
  MappedSku,
  MappedLine,
  MappedReceiptLine,
  InferredField,
  HistoricalSnapshot,
} from "./contracts";
import {
  SOURCE_SHEETS as S,
  indexWorkbook,
  legacyBarcode,
  sourceText,
  preflightWorkbook,
} from "./preflight";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ref = (
  sheet: string,
  row: number,
  column: number | null = null,
  tokenOrdinal: number | null = null,
): SourceRef => ({ sheet, row, column, tokenOrdinal });
const sourceKey = (s: SourceRef) =>
  `${s.sheet}!${s.row}${s.column === null ? "" : ":" + s.column}${s.tokenOrdinal === null ? "" : ":" + s.tokenOrdinal}`;
const unavailable = (): InferredField => ({ value: null, inferred: false, source: null });
const field = (value: string | null, source: SourceRef, inferred = false): InferredField =>
  value === null ? unavailable() : { value, source, inferred };

export function occurredAt(
  value: string | null,
  type: string | undefined,
  date1904: boolean,
): string {
  if (value === null) throw new Error();
  if (type === "n") {
    const m = /^(\d+)(?:\.(\d+))?$/.exec(value);
    if (!m || m[1].length > 7 || (m[2]?.length ?? 0) > 20) throw new Error();
    const days = BigInt(m[1]);
    if (!date1904 && days === 60n) throw new Error();
    const fraction = m[2] ?? "",
      denominator = 10n ** BigInt(fraction.length),
      milliseconds = (BigInt(fraction || "0") * 86400000n + denominator / 2n) / denominator;
    const epoch = date1904
      ? Date.UTC(1904, 0, 1)
      : days < 60n
        ? Date.UTC(1899, 11, 31)
        : Date.UTC(1899, 11, 30);
    const stamp = BigInt(epoch) + days * 86400000n + milliseconds - 7n * 3600000n;
    if (stamp < BigInt(Date.UTC(100, 0, 1)) || stamp > BigInt(Date.UTC(9999, 11, 31)))
      throw new Error();
    return new Date(Number(stamp)).toISOString();
  }
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!m) throw new Error();
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (
    year < 100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    throw new Error();
  const timestamp = new Date(value + (m[8] ? "" : "+07:00"));
  if (!Number.isFinite(+timestamp)) throw new Error();
  return timestamp.toISOString();
}

export function mapWorkbook(workbook: Workbook, approval: MappingApproval): MappedWorkbook {
  const preflight = preflightWorkbook(workbook),
    grid = indexWorkbook(workbook);
  const result: MappedWorkbook = {
    customers: [],
    skus: [],
    prices: [],
    orders: [],
    receipts: [],
    issues: [...preflight.issues],
    provenance: {
      sourceSha256: workbook.sha256,
      mappingVersion: approval.mappingVersion,
      approvedBy: approval.approvedBy,
      date1904: workbook.date1904,
      timeZone: "Asia/Ho_Chi_Minh",
    },
  };
  if (!preflight.ok) return result;
  const value = (sheet: string, row: number, column: number) =>
    grid.at(sheet, row, column)?.value ?? null;
  const raw = (sheet: string, row: number, width: number) =>
    Object.fromEntries(
      Array.from({ length: width }, (_, i) => [
        String.fromCharCode(65 + i),
        value(sheet, row, i + 1),
      ]),
    );
  const issue = (s: SourceRef, code: string, message: string) => {
    let column = s.column ?? 1,
      letters = "";
    while (column) {
      column--;
      letters = String.fromCharCode(65 + (column % 26)) + letters;
      column = Math.floor(column / 26);
    }
    result.issues.push({
      sheet: s.sheet,
      cell: `${letters}${s.row}`,
      code,
      barcode: s.sheet === S.skus ? legacyBarcode(grid.at(s.sheet, s.row, 3)) : null,
      name: s.sheet === S.skus ? (value(s.sheet, s.row, 2) ?? "") : "",
      message,
      ...(s.tokenOrdinal === null ? {} : { tokenOrdinal: s.tokenOrdinal }),
    });
  };
  if (!approval.mappingVersion?.trim() || !approval.approvedBy?.trim()) {
    issue(ref(S.skus, 1), "MAPPING_APPROVAL_REQUIRED", "Thiếu phiên bản/người duyệt mapping");
    return result;
  }
  const businessIds = new Map<Id, string>();
  const businessId = (source: SourceRef): Id | null => {
    const id = approval.businessRows?.[sourceKey(source)];
    if (!id || !uuid.test(id)) {
      issue(
        source,
        "BUSINESS_MAPPING_REQUIRED",
        "Cần UUID từ manifest đã duyệt, không dùng số ID nội bộ",
      );
      return null;
    }
    const canonical = id.toLowerCase() as Id,
      previous = businessIds.get(canonical);
    if (previous && previous !== sourceKey(source)) {
      issue(source, "BUSINESS_ID_COLLISION", "Không gộp các dòng/child source khác nhau");
      return null;
    }
    businessIds.set(canonical, sourceKey(source));
    return canonical;
  };
  const customerBinding = (source: SourceRef): LegacyCustomerId | null => {
    const id = approval.customerRows[sourceKey(source)];
    if (!id || !uuid.test(id)) {
      issue(source, "CUSTOMER_MAPPING_REQUIRED", "Cần mapping khách hàng được duyệt");
      return null;
    }
    return id.toLowerCase() as LegacyCustomerId;
  };
  const decimal = (
    v: string | null,
    s: SourceRef,
    minimum: bigint,
    subtotal = false,
    code = "DECIMAL_INVALID",
  ): string | null => {
    try {
      if (
        v === null ||
        ["e", "b", "d"].includes(grid.at(s.sheet, s.row, s.column ?? 1)?.type ?? "") ||
        parseDecimal(v, subtotal ? SUBTOTAL : QUANTITY_PRICE) < minimum
      )
        throw new Error();
      return v;
    } catch {
      issue(s, code, "Số thập phân thiếu/sai hoặc vượt miền, không ép kiểu");
      return null;
    }
  };
  const vat = (v: string | null, s: SourceRef): boolean | null => {
    if (v === "Có") return true;
    if (v === "Không" || v === "không") return false;
    issue(s, "VAT_INVALID", "VAT nguồn phải là Có/Không/không, không suy đoán giá trị trống");
    return null;
  };
  const customerRows = grid.rows(S.customers, 2, 6),
    firstCustomer = new Map<string, number>(),
    names = new Map<string, number[]>();
  for (const row of customerRows) {
    const name = sourceText(grid.at(S.customers, row, 3)) ?? "",
      key = name.trim();
    if (!firstCustomer.has(key)) firstCustomer.set(key, row);
    names.set(key, [...(names.get(key) ?? []), row]);
    const source = ref(S.customers, row),
      id = customerBinding(source),
      rawCode = sourceText(grid.at(S.customers, row, 2), true),
      code = rawCode?.trim() ? rawCode : approval.customerCodes?.[sourceKey(source)],
      enabled = vat(value(S.customers, row, 5), ref(S.customers, row, 5));
    if (!code || !code.trim() || code.trim() !== code || code.length > 64) {
      issue(
        ref(S.customers, row, 2),
        "CUSTOMER_CODE_REQUIRED",
        "Cần mã khách hàng nguồn hoặc mã được duyệt",
      );
      continue;
    }
    if (!key) {
      issue(ref(S.customers, row, 3), "CUSTOMER_NAME_REQUIRED", "Thiếu tên khách hàng");
      continue;
    }
    if (id !== null && enabled !== null)
      result.customers.push({
        source,
        businessId: id,
        code,
        name,
        address: field(sourceText(grid.at(S.customers, row, 4)), ref(S.customers, row, 4)),
        vatEnabled: enabled,
        raw: raw(S.customers, row, 6),
      });
  }
  const resolveCustomer = (source: SourceRef, name: string): LegacyCustomerId | null => {
    if (Object.hasOwn(approval.customerRows, sourceKey(source))) {
      const id = customerBinding(source);
      if (id && result.customers.some((c) => c.businessId === id)) return id;
      issue(source, "CUSTOMER_MAPPING_REQUIRED", "Mapping phải trỏ đến master khách hàng đã duyệt");
      return null;
    }
    const matches = names.get(name.trim()) ?? [];
    if (matches.length === 1) {
      const id = approval.customerRows[sourceKey(ref(S.customers, matches[0]))];
      if (id && uuid.test(id)) return id.toLowerCase() as LegacyCustomerId;
    }
    issue(
      source,
      "CUSTOMER_MAPPING_REQUIRED",
      "Tên trùng/không khớp cần mapping riêng, không đoán duplicateKeys",
    );
    return null;
  };
  const codes = new Set<string>(),
    customerIds = new Set<LegacyCustomerId>();
  for (const customer of result.customers) {
    if (customerIds.has(customer.businessId))
      issue(
        customer.source,
        "CUSTOMER_ID_COLLISION",
        "Hai dòng master khách hàng không được gộp UUID",
      );
    customerIds.add(customer.businessId);
    const code = customer.code.toLowerCase();
    if (codes.has(code))
      issue(
        ref(S.customers, customer.source.row, 2),
        "CUSTOMER_CODE_DUPLICATE",
        "Mã khách hàng trùng; cần quyết định mapping riêng",
      );
    codes.add(code);
  }
  for (const row of grid.rows(S.skus, 2, 5)) {
    const source = ref(S.skus, row),
      id = businessId(source);
    if (id === null) continue;
    const barcode = legacyBarcode(grid.at(S.skus, row, 3)),
      rawUnit = sourceText(grid.at(S.skus, row, 4)),
      unit = rawUnit?.trim() ? rawUnit : null;
    result.skus.push({
      source,
      businessId: id,
      barcode,
      name: value(S.skus, row, 2)!,
      unit,
      defaultPrice: value(S.skus, row, 5)!,
      active: barcode !== null && unit !== null,
      raw: raw(S.skus, row, 5),
    });
  }
  const skuById = new Map(result.skus.map((s) => [s.businessId, s])),
    barcodes = new Map<string, MappedSku[]>();
  for (const sku of result.skus)
    if (sku.barcode !== null)
      barcodes.set(sku.barcode, [...(barcodes.get(sku.barcode) ?? []), sku]);
  for (const matches of barcodes.values())
    if (matches.length > 1)
      for (const sku of matches) {
        sku.active = false;
        issue(
          ref(S.skus, sku.source.row, 3),
          "BARCODE_DUPLICATE",
          "Barcode trùng giữa các dòng SKU độc lập",
        );
      }
  const headers = new Map<string, number>();
  for (const column of grid.columns(S.skus, 1)) {
    const name = value(S.skus, 1, column);
    if (column >= 6 && name?.trim()) headers.set(name.trim(), column);
  }
  const pricePairs = new Set<string>();
  for (const [name, column] of headers) {
    const customer = resolveCustomer(ref(S.skus, 1, column), name);
    if (customer === null) continue;
    for (const sku of result.skus) {
      const source = ref(S.skus, sku.source.row, column),
        v = value(S.skus, sku.source.row, column),
        price = v === null || !v.trim() ? null : decimal(v, source, 0n, false, "PRICE_INVALID");
      if (price !== null && parseDecimal(price, QUANTITY_PRICE) > 0n) {
        try {
          parseNativePrice(price);
        } catch {
          issue(source, "PRICE_INVALID", "Giá master vượt giới hạn giá bán ERP");
          continue;
        }
      }
      const pair = `${customer}:${sku.businessId}`;
      if (pricePairs.has(pair)) {
        issue(
          source,
          "PRICE_MAPPING_COLLISION",
          "Hai header khác tên trỏ cùng khách hàng, cần quyết định precedence",
        );
        continue;
      }
      pricePairs.add(pair);
      result.prices.push({
        source,
        customerId: customer,
        salesItemId: sku.businessId,
        price: price !== null && parseDecimal(price, QUANTITY_PRICE) > 0n ? price : null,
        rawValue: v,
      });
    }
  }
  const decisionFingerprint = (source: SourceRef, width: number): string => {
    const fields = Array.from({ length: width }, (_, i) => ({
      value: value(source.sheet, source.row, i + 1),
      type: grid.at(source.sheet, source.row, i + 1)?.type ?? null,
    }));
    const dateCell = grid.at(source.sheet, source.row, source.sheet === S.orders ? 1 : 2);
    let timestamp: string | null = null;
    try {
      timestamp = occurredAt(dateCell?.value ?? null, dateCell?.type, workbook.date1904);
    } catch {
      timestamp = null;
    }
    return createHash("sha256")
      .update(
        JSON.stringify([
          source.sheet === S.receipts ? "receipt_decision_v3" : "source_decision_v2",
          source.sheet,
          source.row,
          source.column,
          source.tokenOrdinal,
          fields,
          workbook.date1904,
          timestamp,
          ...(source.sheet === S.receipts
            ? [legacyBarcode(grid.at(source.sheet, source.row, 3))]
            : []),
        ]),
      )
      .digest("hex");
  };
  const exception = (source: SourceRef, width: number): string | null => {
    const fingerprint = decisionFingerprint(source, width),
      decision = approval.exceptions?.[sourceKey(ref(source.sheet, source.row))];
    if (decision?.reference?.trim() && decision.fingerprint === fingerprint)
      return decision.reference;
    issue(
      source,
      "PENDING_EXCEPTION",
      "Cần tham chiếu quyết định đã duyệt gắn với fingerprint toàn dòng nguồn",
    );
    return null;
  };
  const resolveSku = (source: SourceRef, key: string, receipt = false): MappedSku | null => {
    const alias = approval.skuAliases?.[sourceKey(source)];
    if (Object.hasOwn(approval.skuAliases ?? {}, sourceKey(source))) {
      if (!alias || alias.fingerprint !== decisionFingerprint(source, receipt ? 6 : 5)) {
        issue(source, "SKU_ALIAS_STALE", "Quyết định alias không còn khớp raw evidence/epoch");
        return null;
      }
      const sku = uuid.test(alias.businessId)
        ? skuById.get(alias.businessId.toLowerCase() as Id)
        : undefined;
      if (sku) return sku;
      issue(source, "SKU_MAPPING_REQUIRED", "Mapping SKU không trỏ tới source SP hợp lệ");
      return null;
    }
    const matches = receipt ? result.skus.filter((s) => s.name === key) : (barcodes.get(key) ?? []);
    if (receipt) {
      const barcodeMatches =
        barcodes.get(legacyBarcode(grid.at(source.sheet, source.row, 3)) ?? "") ?? [];
      if (
        barcodeMatches.length &&
        matches.length &&
        (!barcodeMatches.every((b) => matches.some((m) => m.businessId === b.businessId)) ||
          !matches.every((m) => barcodeMatches.some((b) => m.businessId === b.businessId)))
      ) {
        issue(
          source,
          "SKU_EVIDENCE_CONFLICT",
          "Barcode và tên nhập kho trỏ SKU khác nhau, cần quyết định explicit",
        );
        return null;
      }
    }
    if (matches.length === 1) return matches[0];
    issue(
      source,
      "SKU_MAPPING_REQUIRED",
      "Mã/tên không khớp duy nhất, cần mapping alias được duyệt",
    );
    return null;
  };
  const date = (sheet: string, row: number, column: number): string | null => {
    const cell = grid.at(sheet, row, column);
    try {
      return occurredAt(cell?.value ?? null, cell?.type, workbook.date1904);
    } catch {
      issue(
        ref(sheet, row, column),
        "DATE_INVALID",
        "Ngày nguồn không hợp lệ hoặc không có timezone/epoch xác định",
      );
      return null;
    }
  };
  const snapshot = (row: number, name: string): HistoricalSnapshot => {
    const first = firstCustomer.get(name.trim()),
      customer =
        first === undefined ? undefined : result.customers.find((c) => c.source.row === first);
    return {
      customerName: field(name, ref(S.orders, row, 2)),
      address: customer
        ? field(customer.address.value, ref(S.customers, customer.source.row, 4), true)
        : unavailable(),
      vatEnabled: customer
        ? {
            value: customer.vatEnabled,
            inferred: true,
            source: ref(S.customers, customer.source.row, 5),
          }
        : { value: null, inferred: false, source: null },
      companyHeader: unavailable(),
      template: unavailable(),
      notes: unavailable(),
      calculationVersion: unavailable(),
      wordsRuleVersion: unavailable(),
      amountInWords: unavailable(),
    };
  };
  for (const row of grid.rows(S.orders, 2, 5)) {
    const customerName = sourceText(grid.at(S.orders, row, 2));
    if (!customerName?.trim()) {
      issue(
        ref(S.orders, row, 2),
        "CUSTOMER_NAME_REQUIRED",
        "Tên khách hàng lịch sử phải là văn bản nguồn hợp lệ",
      );
      continue;
    }
    const before = result.issues.length,
      source = ref(S.orders, row),
      id = businessId(source),
      customer = resolveCustomer(source, customerName),
      time = date(S.orders, row, 1),
      subtotal = decimal(value(S.orders, row, 3), ref(S.orders, row, 3), -(10n ** 42n) + 1n, true),
      visible = value(S.orders, row, 5);
    if (!["1", "0", "True", "False"].includes(visible ?? ""))
      issue(ref(S.orders, row, 5), "VISIBILITY_INVALID", "Hiển thị phải là boolean nguồn rõ ràng");
    const serialized = value(S.orders, row, 4) ?? "",
      tokens = serialized.split("|");
    if (tokens.at(-1) === "") tokens.pop();
    if (!serialized || !serialized.endsWith("|") || tokens.length > IMPORT_LIMITS.documentTokens)
      issue(ref(S.orders, row, 4), "TOKEN_INVALID", "Số token dòng không hợp lệ");
    const lines: MappedLine[] = [],
      refs = new Set<string>();
    let lineSubtotal = "0";
    for (const [index, token] of tokens.entries()) {
      const s = ref(S.orders, row, 4, index + 1),
        parts = token.split(",");
      if (parts.length !== 3) {
        issue(s, "TOKEN_INVALID", "Token phải đúng mã,lượng,giá");
        continue;
      }
      const [key, q, p] = parts;
      if (!key.trim()) {
        issue(s, "TOKEN_KEY_REQUIRED", "Thiếu mã/tên raw");
        continue;
      }
      const qty = decimal(q, s, 1n),
        price = decimal(p, s, 0n),
        lineId = businessId(s);
      if (qty === null || price === null || lineId === null) continue;
      let sku: MappedSku | null = null,
        reportOnly = false;
      if (["a11", "8938565196437"].includes(key)) {
        if (!approval.reportOnlyCodes.includes(key)) {
          issue(s, "REPORT_ONLY_APPROVAL_REQUIRED", "Thiếu mapping report-only Q7");
          continue;
        }
        const approved = exception(source, 5);
        if (!approved) continue;
        refs.add(approved);
        reportOnly = true;
      } else {
        sku = resolveSku(s, key);
        if (!sku) continue;
      }
      const rawName = sku && key === sku.name;
      lines.push({
        source: s,
        businessId: lineId,
        rawKey: key,
        salesItemId: sku?.businessId ?? null,
        qty,
        unitPrice: price,
        stockPolicy: reportOnly ? "approved_report_only" : "mapped",
        name: sku
          ? rawName
            ? field(key, s)
            : field(sku.name, ref(S.skus, sku.source.row, 2), true)
          : unavailable(),
        unit: sku ? field(sku.unit, ref(S.skus, sku.source.row, 4), true) : unavailable(),
      });
      lineSubtotal = addDecimal(
        lineSubtotal,
        multiplyDecimal(qty, price, QUANTITY_PRICE, LINE_AMOUNT),
        SUBTOTAL,
      );
    }
    let resolution: "accepted_excel_origin" | null = null;
    if (
      subtotal !== null &&
      parseDecimal(subtotal, SUBTOTAL) !== parseDecimal(lineSubtotal, SUBTOTAL)
    ) {
      const approved = exception(source, 5);
      if (approved) {
        refs.add(approved);
        resolution = "accepted_excel_origin";
      }
    }
    if (
      result.issues.length === before &&
      id !== null &&
      customer !== null &&
      time !== null &&
      subtotal !== null
    )
      result.orders.push({
        source,
        businessId: id,
        customerId: customer,
        occurredAt: time,
        visible: visible === "1" || visible === "True",
        customerSubtotal: subtotal,
        lineSubtotal,
        lines,
        exceptionRefs: [...refs],
        legacyResolution: resolution,
        calculationMode: "legacy_dual",
        snapshot: snapshot(row, customerName),
        raw: raw(S.orders, row, 5),
      });
  }
  for (const row of grid.rows(S.receipts, 4, 6)) {
    const before = result.issues.length,
      source = ref(S.receipts, row),
      lineSource = ref(S.receipts, row, 6),
      id = businessId(source),
      lineId = businessId(lineSource),
      time = date(S.receipts, row, 2),
      qty = decimal(value(S.receipts, row, 6), lineSource, 0n),
      name = value(S.receipts, row, 4),
      sku = resolveSku(lineSource, name ?? "", true),
      refs: string[] = [];
    const zero = qty !== null && parseDecimal(qty, QUANTITY_PRICE) === 0n;
    if (zero) {
      const approved = exception(source, 6);
      if (approved) refs.push(approved);
    }
    if (
      result.issues.length !== before ||
      id === null ||
      lineId === null ||
      time === null ||
      qty === null ||
      !sku
    )
      continue;
    const line: MappedReceiptLine = {
      source: lineSource,
      businessId: lineId,
      rawKey: value(S.receipts, row, 3) ?? "",
      salesItemId: sku.businessId,
      qty,
      unitPrice: null,
      stockPolicy: zero ? "non_posting" : "mapped",
      name: field(name, ref(S.receipts, row, 4)),
      unit: field(value(S.receipts, row, 5), ref(S.receipts, row, 5)),
    };
    result.receipts.push({
      source,
      businessId: id,
      occurredAt: time,
      lines: [line],
      exceptionRefs: refs,
      raw: raw(S.receipts, row, 6),
    });
  }
  return result;
}
