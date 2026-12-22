import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAdmin } from "../services/context";
import { Button } from "../shared/ui/primitives";

export function useSaveMarker(kind: "items" | "prices", inMemory: boolean) {
  const { session, http } = useAdmin();
  const cache = useQueryClient();
  const storage = "erp-" + kind + ":" + session?.userId;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  function read() {
    try {
      return sessionStorage.getItem(storage);
    } catch {
      return undefined;
    }
  }
  const marker = read();
  const blocked = !inMemory && marker !== null;
  function begin(key: string) {
    const prior = read();
    if (prior !== null && prior !== key) return false;
    try {
      sessionStorage.setItem(storage, key);
      setMessage("");
      return true;
    } catch {
      setMessage("Cần cho phép lưu trữ phiên trước khi lưu.");
      return false;
    }
  }
  function clear(key: string) {
    if (read() === key) sessionStorage.removeItem(storage);
  }
  async function check() {
    if (!marker || busy) return;
    setBusy(true);
    try {
      const result = await http!.request<{ saved: boolean }>("/api/erp/" + kind + "/reconcile", {
        method: "POST",
        body: { key: marker },
        retryOnUnauthorized: false,
      });
      if (typeof result?.saved !== "boolean") throw new Error();
      clear(marker);
      setMessage(
        result.saved
          ? "Đã lưu lần thay đổi trước."
          : "Chưa tìm thấy lần lưu trước. Kiểm tra dữ liệu trước khi nhập lại.",
      );
      void cache.invalidateQueries({ queryKey: ["bibi-admin", "erp"] });
    } catch {
      setMessage("Không thể tra cứu. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  }
  const panel = (
    <>
      {blocked &&
        (marker ? (
          <div role="alert">
            Chưa rõ kết quả lần lưu trước.{" "}
            <Button loading={busy} onClick={check}>
              Tra cứu lần lưu
            </Button>
          </div>
        ) : (
          <p role="alert">Cần cho phép lưu trữ phiên trước khi lưu.</p>
        ))}
      {message && <p role="status">{message}</p>}
    </>
  );
  return { blocked, begin, clear, panel };
}
