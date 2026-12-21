import { useState } from "react";
import { useAdmin } from "../services/context";
import { canCode } from "../accounts/permissions";
import { Button } from "../shared/ui/primitives";
import { makeCsv, downloadBlob } from "../shared/lib/text";

export function PageCsv<T>({
  resource,
  path,
  fields,
}: {
  resource: "customers" | "sales" | "stock";
  path: string;
  fields: Record<string, (row: T) => unknown>;
}) {
  const { session, http } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!http || session?.kind !== "http" || !canCode(session, resource + ".export")) return null;
  async function save() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const page = await http!.request<{ customers?: T[]; rows?: T[] }>(
        "/api/erp/" + path + "&export=1",
        { retryOnUnauthorized: false },
      );
      const rows = resource === "customers" ? page.customers : page.rows;
      if (!rows?.length) throw new Error("Empty page");
      const csv = makeCsv([
        Object.keys(fields),
        ...rows.map((row) => Object.values(fields).map((get) => get(row) ?? "-")),
      ]);
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), resource + ".csv");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="outline" disabled={busy} onClick={save}>
        Xuất CSV trang này
      </Button>
      {failed && <p role="alert">Không thể xuất CSV. Kiểm tra quyền và tải lại danh sách.</p>}
    </>
  );
}
