import { issue, type Row, type Issue, type Kind } from "../sheet-import/sheet";
export type { Issue };
export function duplicates(kind: Kind | "prices", index: number, errors: Issue[]) {
  const seen = new Map<string, Row>();
  const marked = new Set<string>();
  return (key: string, row: Row) => {
    if (!key) return;
    const first = seen.get(key);
    if (!first) {
      seen.set(key, row);
      return;
    }
    const report = (r: Row, other: Row) =>
      errors.push({
        ...issue(
          kind,
          r,
          index,
          (kind === "prices"
            ? "Trùng sản phẩm và khách hàng"
            : index === 4
              ? "Trùng mã vạch"
              : "Trùng mã") +
            " với dòng " +
            other.row +
            ".",
        ),
        relatedRow: other.row,
      });
    if (!marked.has(key)) report(first, row);
    marked.add(key);
    report(row, first);
  };
}
