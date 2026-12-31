import type { ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DeleteTable } from "./Deletion";

import type { Paging } from "./paging";
export function ServerTable<T extends { id: string }>({
  data,
  filter,
  change,
  columns,
  orderRevision,
  selectionActions,
}: {
  data: { rows: T[]; total?: number; more: boolean };
  filter: Paging;
  change: (next: Paging) => void;
  selectionActions?: (rows: T[], clear: () => void) => ReactNode;
  orderRevision?: (row: T) => number;
  columns: ColumnDef<T, unknown>[];
}) {
  const pageSize = filter.limit ?? 25;
  const page = 1 + filter.offset / pageSize;
  return (
    <DeleteTable<T>
      kind={orderRevision ? "orders" : undefined}
      revision={orderRevision}
      selectionActions={selectionActions}
      hideSearch
      columns={columns}
      pageSizes={[10, 20, 25, 50, 100]}
      result={{
        items: data.rows,
        total: data.total ?? filter.offset + (data.more ? pageSize + 1 : data.rows.length),
        page,
        pageSize,
      }}
      state={{
        page,
        pageSize,
        search: "",
        filters: {},
        columnVisibility: filter.columns,
        sort: filter.sort,
      }}
      onStateChange={(s) =>
        change({
          offset: (s.page - 1) * s.pageSize,
          limit: s.pageSize,
          sort: s.sort,
          columns: s.columnVisibility,
        })
      }
    />
  );
}
