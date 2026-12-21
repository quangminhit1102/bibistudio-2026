import type { TableState } from "../shared/tables/data-table";
export type Paging = {
  offset: number;
  limit?: number;
  sort?: TableState["sort"];
  columns?: TableState["columnVisibility"];
};
export function pagingParams({ offset, limit = 25, sort }: Paging) {
  return {
    offset: String(offset),
    limit: String(limit),
    ...(sort ? { sort: sort.field, direction: sort.direction } : {}),
  };
}
