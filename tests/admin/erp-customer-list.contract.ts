import type { listCustomers } from "../../backend/src/erp/customers/read";
import type { useCustomerApi } from "../../src/features/admin/erp/customers/api";

type ServerPage = Awaited<ReturnType<typeof listCustomers>>;
type ClientPage = Awaited<ReturnType<ReturnType<typeof useCustomerApi>["getCustomers"]>>;
type Row = ServerPage["customers"][number];

// Remove mysql2 metadata and the server-only UUID brand from the wire shape.
type WireRow = {
  [
    K in keyof Row as string extends K
      ? never
      : number extends K
        ? never
        : K extends "constructor"
          ? never
          : K
  ]: K extends "id" ? (Row[K] extends string ? string : Row[K]) : Row[K];
};
type WirePage = Omit<ServerPage, "customers"> & { customers: WireRow[] };
type Assert<T extends true> = T;
type ServerToClient = Assert<WirePage extends ClientPage ? true : false>;
type ClientToServer = Assert<ClientPage extends WirePage ? true : false>;
