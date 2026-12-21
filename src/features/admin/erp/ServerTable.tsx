import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "../shared/tables/data-table";

import type { Paging } from "./paging";
export function ServerTable<T extends { id: string }>({
  data,
  filter,
  change,
  columns,
}: {
  data: { rows: T[]; total?: number; more: boolean };
  filter: Paging;
  change: (next: Paging) => void;
  columns: ColumnDef<T, unknown>[];
}) {
  const pageSize = filter.limit ?? 25;
  const page = 1 + filter.offset / pageSize;
  return (
    <DataTable<T>
      hideSearch
      selectable={false}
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
