import { ApiError } from "../../http/errors";
import type { BusinessId, Decimal, Id } from "../contracts";

export type IdentityKind =
  "customer" | "sku" | "price" | "order" | "receipt" | "order_line" | "receipt_line";
export type IdentityEntry = { source: SourceRef; fingerprint: string; hidden?: boolean } & (
  | { kind: "customer"; businessId: LegacyCustomerId | null }
  | { kind: Exclude<IdentityKind, "customer">; businessId: BusinessId | null }
);
export type IdentityManifest = {
  datasetId: BusinessId;
  sourceSha256: string;
  sourceVersion: string;
  mappingVersion: string;
  importerVersion: string;
  approvalRef: string;
  rows: IdentityEntry[];
};
export type IdentityDiff = {
  unchanged: SourceRef[];
  added: SourceRef[];
  edited: SourceRef[];
  hidden: SourceRef[];
  unhidden: SourceRef[];
  missing: SourceRef[];
  ambiguous: SourceRef[];
};

export type ReconcileScope = {
  customerSubtotal: string;
  productSubtotal: string;
  revenueQty: string;
  stockSoldQty: string;
  reportOnlyQty: string;
  reportOnlyAmount: string;
};
export type ReconcileComparison = { key: string; expected: string; actual: string; source: string };
export type ReconcileResult = ReconcileScope & {
  ok: boolean;
  discrepancy: string;
  stockMismatches: BusinessId[];
  pending: string[];
  priceDifferences?: {
    row: number;
    column: number | null;
    excel: string | null;
    erp: string | null;
  }[];
  endingOnly: true;
  receiptHash: string;
  dataRevision: string;
  customerMonthCellsCompared: number;
  productKeysCompared: number;
  skuRowsCompared: number;
  scopes: { visible: ReconcileScope; all: ReconcileScope };
  nativeSimulation: { subtotal: string; excludedReportOnlyQty: string; policy: "q2-positive-v1" };
  comparisons: {
    customerMonths: ReconcileComparison[];
    products: ReconcileComparison[];
    stock: ReconcileComparison[];
  };
};

declare const legacyCustomerIdentity: unique symbol;
export type LegacyCustomerId = string & { readonly [legacyCustomerIdentity]: true };
export type SourceRef = {
  sheet: string;
  row: number;
  column: number | null;
  tokenOrdinal: number | null;
};
export type InferredField = { value: string | null; inferred: boolean; source: SourceRef | null };
export type InferredBoolean = {
  value: boolean | null;
  inferred: boolean;
  source: SourceRef | null;
};
export type ImportIssue = {
  sheet: string;
  cell: string;
  code: string;
  barcode: string | null;
  name: string;
  message: string;
  tokenOrdinal?: number;
};
export type Preflight = {
  ok: boolean;
  issues: ImportIssue[];
  sourceSha256: string;
  skuCount: number;
};
export type MappingApproval = {
  mappingVersion: string;
  customerRows: Record<string, string>;
  reportOnlyCodes: string[];
  approvedBy: string;
  businessRows?: Record<string, Id>;
  customerCodes?: Record<string, string>;
  skuAliases?: Record<string, { businessId: Id; fingerprint: string }>;
  exceptions?: Record<string, { fingerprint: string; reference: string }>;
};
export type MappedCustomer = {
  source: SourceRef;
  businessId: LegacyCustomerId;
  code: string;
  name: string;
  address: InferredField;
  vatEnabled: boolean;
  raw: Record<string, string | null>;
};
export type MappedSku = {
  source: SourceRef;
  businessId: Id;
  barcode: string | null;
  name: string;
  unit: string | null;
  defaultPrice: Decimal;
  active: boolean;
  raw: Record<string, string | null>;
};
export type MappedPrice = {
  source: SourceRef;
  customerId: LegacyCustomerId;
  salesItemId: Id;
  price: Decimal | null;
  rawValue: string | null;
};
export type MappedLine = {
  source: SourceRef;
  businessId: Id;
  rawKey: string;
  salesItemId: Id | null;
  qty: Decimal;
  unitPrice: Decimal;
  stockPolicy: "mapped" | "approved_report_only" | "non_posting";
  name: InferredField;
  unit: InferredField;
};
export type MappedReceiptLine = Omit<MappedLine, "unitPrice"> & { unitPrice: null };
export type HistoricalSnapshot = {
  customerName: InferredField;
  address: InferredField;
  vatEnabled: InferredBoolean;
  companyHeader: InferredField;
  template: InferredField;
  notes: InferredField;
  calculationVersion: InferredField;
  wordsRuleVersion: InferredField;
  amountInWords: InferredField;
};
export type MappedOrder = {
  source: SourceRef;
  businessId: Id;
  customerId: LegacyCustomerId | null;
  occurredAt: string;
  visible: boolean;
  customerSubtotal: Decimal;
  lineSubtotal: Decimal;
  lines: MappedLine[];
  exceptionRefs: string[];
  legacyResolution: "accepted_excel_origin" | null;
  calculationMode: "legacy_dual";
  snapshot: HistoricalSnapshot;
  raw: Record<string, string | null>;
};
export type MappedReceipt = {
  source: SourceRef;
  businessId: Id;
  occurredAt: string;
  lines: MappedReceiptLine[];
  exceptionRefs: string[];
  raw: Record<string, string | null>;
};
export type MappedWorkbook = {
  customers: MappedCustomer[];
  skus: MappedSku[];
  prices: MappedPrice[];
  orders: MappedOrder[];
  receipts: MappedReceipt[];
  issues: ImportIssue[];
  provenance: {
    sourceSha256: string;
    mappingVersion: string;
    approvedBy: string;
    date1904: boolean;
    timeZone: "Asia/Ho_Chi_Minh";
  };
};

export type Cell = {
  sheet: string;
  address: string;
  type: string;
  value: string | null;
  formula: string | null;
  rawPartHash: string;
  styleIndex?: number;
  numberFormat?: string;
  numberFormatId?: string;
  displayValue?: string | null;
};
export type Workbook = {
  sha256: string;
  cells: Cell[];
  rawParts: Map<string, Uint8Array>;
  date1904: boolean;
  externalRelationships: { part: string; id: string; type: string; target: string }[];
};
export const IMPORT_LIMITS = Object.freeze({
  compressed: 20 * 1024 * 1024,
  inflated: 200 * 1024 * 1024,
  entries: 2000,
  cells: 200000,
  rows: 50000,
  cellBytes: 32768,
  documentTokens: 1000,
});
export const invalidFile = () =>
  new ApiError(400, "IMPORT_FILE_INVALID", "Tệp Excel không hợp lệ hoặc không được hỗ trợ");
export const fileLimit = () =>
  new ApiError(413, "IMPORT_FILE_LIMIT", "Tệp Excel vượt giới hạn xử lý");
export function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ApiError(409, "IMPORT_CANCELLED", "Đã hủy đọc tệp Excel");
}
export function boundedText(text: string): string {
  if (Buffer.byteLength(text, "utf8") > IMPORT_LIMITS.cellBytes) throw fileLimit();
  return text;
}
