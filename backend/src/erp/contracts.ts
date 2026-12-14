import type { Pool } from "mysql2/promise";
import type { Clock } from "../config";
import type { ContentCapability } from "../content/capability";

declare const businessIdentity: unique symbol;
declare const internalIdentity: unique symbol;

export type BusinessId = string & { readonly [businessIdentity]: true };
export type InternalId = string & { readonly [internalIdentity]: true };
export type Id = BusinessId;
export type Decimal = string;

export type Effect = { salesItemId: InternalId; qty: Decimal };
export type Money = { subtotal: Decimal; vatAmount: Decimal; total: Decimal };
export type EngineContext = {
  pool: Pool;
  writerPool?: Pool;
  clock: Clock;
  contentCapability?: ContentCapability;
};
