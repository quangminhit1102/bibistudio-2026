import { useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { can } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";

export type Summary = {
  id: string;
  code: string;
  name: string;
  source: "excel_import" | "erp_native";
  state: "active" | "inactive" | "deleted";
  address: string | null;
  phone: string | null;
  email: string | null;
  representative: string | null;
  revision: number;
  vat: number;
  active: number;
  deleted: string | null;
};
export type Filter = {
  q: string;
  row: number;
  source: Summary["source"] | "all";
  status: Summary["state"] | "all" | "hidden";
};

const customerRoot = ["bibi-admin", "erp", "customers"];

export function customerKeys(sessionId: string, id?: string): readonly string[] {
  const root = [...customerRoot, sessionId];
  return id ? [...root, "detail", id] : root;
}

export function useCustomerApi() {
  const { http, session } = useAdmin();
  const client = useQueryClient();
  const principal = session?.kind === "http" ? session.principal : null;
  const scope =
    principal && http && can(session, "erp_customers", "view")
      ? JSON.stringify([
          principal.id,
          principal.revision,
          principal.fullAccess,
          principal.permissions,
        ])
      : null;
  useLayoutEffect(() => {
    client.removeQueries({
      queryKey: customerRoot,
      predicate: (query) => query.queryKey[customerRoot.length] !== scope,
    });
  }, [client, scope]);
  function getCustomers(filter: Filter, signal: AbortSignal) {
    const params = new URLSearchParams({ ...filter, row: String(filter.row) });
    return http!.request<{ customers: Summary[]; moreCustomers: boolean }>(
      "/api/erp/customers?" + params,
      { signal },
    );
  }
  return { scope, restore: can(session, "erp_customers", "restore"), getCustomers };
}
