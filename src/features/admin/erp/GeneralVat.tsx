import { useState } from "react";
import { useAdmin } from "../services/context";

import { Button, Modal } from "../shared/ui/primitives";
type Vat = { rate: number; revision: number; unavailable?: boolean };
export function GeneralVat() {
  const { session, http } = useAdmin();
  if (session?.kind !== "http" || !session.principal.fullAccess || !http) return null;
  return <VatButton />;
}
function VatButton() {
  const { session, http } = useAdmin();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const url = "/api/erp/settings";
  const [data, setData] = useState<Vat>(),
    [isError, setFail] = useState(false);
  async function refetch() {
    setFail(false);
    setData(undefined);
    try {
      setData(await http!.request<Vat>(url, { retryOnUnauthorized: false }));
    } catch {
      setFail(true);
    }
  }
  if (session?.kind !== "http" || !session.principal.fullAccess || !http) return null;
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setError("");
          setOpen(true);
          void refetch();
        }}
      >
        Cấu hình VAT
      </Button>
      {open && (
        <Modal className="vat-settings" title="Cấu hình VAT" open={open} onOpenChange={setOpen}>
          {isError || data?.unavailable ? (
            <p role="alert">Chưa thể tải cấu hình thuế.</p>
          ) : data ? (
            <form
              className="a-dialog-body vat-form"
              key={data.revision}
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy) return;
                setBusy(true);
                setError("");
                const rate = Number(new FormData(e.currentTarget).get("rate"));
                try {
                  await http.request(url, {
                    method: "POST",
                    body: { revision: data.revision, rate },
                    retryOnUnauthorized: false,
                  });
                  await refetch();
                  setOpen(false);
                } catch {
                  setError("Không lưu được. Hãy kiểm tra cấu hình hiện tại.");
                  await refetch();
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label>
                Thuế suất VAT (%)
                <input
                  name="rate"
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  required
                  defaultValue={data.rate}
                />
              </label>
              <p>
                Áp dụng khi bật VAT cho khách hàng và lập phiếu mới. Phiếu đã lưu giữ nguyên thuế
                suất.
              </p>
              {error && <p role="alert">{error}</p>}
              <footer>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                >
                  Hủy
                </Button>
                <Button variant="primary" type="submit" disabled={busy}>
                  Lưu cấu hình
                </Button>
              </footer>
            </form>
          ) : (
            <p>Đang tải…</p>
          )}
        </Modal>
      )}
    </>
  );
}
