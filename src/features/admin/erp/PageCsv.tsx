import { useLayoutEffect, useRef, useState } from "react";
import { useAdmin } from "../services/context";
import { canCode } from "../accounts/permissions";
import { Download } from "lucide-react";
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
  const pending = useRef<AbortController | null>(null);
  const allowed = session?.kind === "http" && canCode(session, resource + ".export");
  const revision = session?.kind === "http" ? session.principal.revision : undefined;
  useLayoutEffect(() => {
    setBusy(false);
    setFailed(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [path, allowed, session?.userId, revision]);
  if (!http || !allowed) return null;
  async function save() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const page = await http!.request<{ customers?: T[]; rows?: T[] }>(
        "/api/erp/" + path + "&export=1",
        { retryOnUnauthorized: false, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const rows = resource === "customers" ? page.customers : page.rows;
      if (!rows?.length) throw new Error("Empty page");
      const csv = makeCsv([
        Object.keys(fields),
        ...rows.map((row) => Object.values(fields).map((get) => get(row) ?? "-")),
      ]);
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), resource + ".csv");
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <Button
        size="sm"
        style={{ width: "fit-content", justifySelf: "start" }}
        variant="outline"
        disabled={busy}
        onClick={save}
      >
        <Download size={15} aria-hidden /> Xuất CSV trang này
      </Button>
      {failed && <p role="alert">Không thể xuất CSV. Kiểm tra quyền và tải lại danh sách.</p>}
    </>
  );
}
