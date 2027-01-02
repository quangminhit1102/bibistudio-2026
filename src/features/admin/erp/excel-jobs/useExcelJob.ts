import { useEffect, useRef, useState } from "react";
import { AdminHttpError, type AdminHttpClient } from "@/lib/admin-http";
import {
  api,
  digest,
  receiptOf,
  retry,
  type Job,
  type Kind,
  type Receipt,
  type Config,
  type StockTarget,
} from "./client";

export function useLimits(http?: AdminHttpClient | null) {
  const [config, set] = useState<Config | null>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!http?.excelLimits || failed) return;
    const controller = new AbortController();
    http.excelLimits(controller.signal).then(set, (e) => {
      if (controller.signal.aborted) return;
      if (e instanceof AdminHttpError && e.status === 404) set(null);
      else fail(true);
    });
    return () => controller.abort();
  }, [http, failed]);
  return { config: http?.excelLimits ? config : null, failed, reload: () => fail(false) };
}

export function useExcelJob(
  http: AdminHttpClient,
  kind: Kind,
  config: Config,
  target?: StockTarget,
) {
  const [job, select] = useState<Job>();
  const [jobs, list] = useState<Job[]>([]);
  const [error, fail] = useState("");
  const [busy, status] = useState("");
  const [uncertain, check] = useState(false);
  const [repeat, ask] = useState<File>();
  const [saved, finish] = useState(false);
  const current = useRef<AbortController | null>(null);
  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (current.current) return;
    const c = new AbortController();
    current.current = c;
    status(label);
    fail("");
    try {
      await action(c.signal);
    } catch (e) {
      if (!c.signal.aborted)
        fail(
          e instanceof AdminHttpError
            ? e.message
            : "Không thể hoàn tất. Vui lòng kiểm tra kết nối và thử lại.",
        );
    } finally {
      if (current.current === c) {
        current.current = null;
        status("");
      }
    }
  }
  useEffect(() => {
    const c = new AbortController();
    http.request<Job[]>(api, { signal: c.signal }).then(
      (data) => {
        if (!c.signal.aborted)
          list(
            data.filter((j) => {
              if (j.kind !== kind) return false;
              if (!target) return true;
              const t = j.target;
              return target.action === "create"
                ? t?.action === "create"
                : t?.action === "edit" && t.id === target.id && t.revision === target.revision;
            }),
          );
      },
      () => {
        if (!c.signal.aborted) fail("Không tải được danh sách phiên. Đóng rồi mở lại để thử lại.");
      },
    );
    return () => {
      c.abort();
      current.current?.abort();
      current.current = null;
    };
  }, [http, kind, target]);
  function update(next: Job, signal: AbortSignal) {
    signal.throwIfAborted();
    select(next);
    list((rows) => rows.filter((j) => j.id !== next.id));
    if (next.state === "committed" && !receiptOf(next)) throw Error();
    return next;
  }
  const read = (id: string, signal: AbortSignal) =>
    http.request<Job>(api + "/" + id, { signal }).then((j) => update(j, signal));
  async function validate(j: Job, signal: AbortSignal) {
    status("Đang kiểm tra toàn bộ tệp");
    const path = api + "/" + j.id + "/validate";
    do {
      j = update(
        await retry(() => http.request<Job>(path, { method: "POST", body: {}, signal }), signal),
        signal,
      );
    } while (j.state === "validating");
    if (j.state === "stale") fail("Dữ liệu đã thay đổi. Hãy kiểm tra lại toàn bộ tệp.");
  }
  function resume(id: string) {
    return run("Đang tải phiên", async (signal) => {
      ask(undefined);
      const j = await read(id, signal);
      if (["uploaded", "validating", "stale"].includes(j.state)) await validate(j, signal);
    });
  }
  function upload(file: File, again = false) {
    return run("Đang kiểm tra tệp", async (signal) => {
      ask(undefined);
      if (!/\.xlsx$/i.test(file.name) || !file.size || file.size > config.maxBytes) {
        fail("Chọn tệp .xlsx không rỗng trong giới hạn kích thước.");
        return;
      }
      const sha256 = await digest(file, signal);
      signal.throwIfAborted();
      let next: Job;
      if (job?.missingParts.length) {
        if (sha256 !== job.sha256 || file.size !== job.size) {
          fail("Hãy chọn lại đúng tệp ban đầu.");
          return;
        }
        next = await read(job.id, signal);
      } else {
        const body = {
          kind,
          sha256,
          key: crypto.randomUUID(),
          size: file.size,
          target,
          repeat: again,
        };
        try {
          next = update(
            await retry(() => http.request<Job>(api, { method: "POST", body, signal }), signal),
            signal,
          );
        } catch (e) {
          if (e instanceof AdminHttpError && e.code === "EXCEL_DIFFERENT_TARGET") ask(file);
          throw e;
        }
        if (receiptOf(next)) {
          ask(file);
          return;
        }
      }
      status("Đang tải tệp");
      for (const index of next.missingParts) {
        const start = index * config.partSize;
        const rawBody = file.slice(start, start + config.partSize, "application/octet-stream");
        const path =
          api + "/" + next.id + "/parts/" + index + "?sha256=" + (await digest(rawBody, signal));
        next = update(
          await retry(() => http.request<Job>(path, { method: "PUT", rawBody, signal }), signal),
          signal,
        );
      }
      if (["uploaded", "validating", "stale"].includes(next.state)) await validate(next, signal);
    });
  }
  async function reconcile(j: Job, signal: AbortSignal) {
    status("Đang kiểm tra kết quả");
    check(true);
    const latest = await read(j.id, signal);
    check(false);
    if (receiptOf(latest)) finish(true);
    else if (latest.state === "ready" || latest.state === "invalid" || latest.state === "stale") {
      select({ ...latest, state: "stale", previewVersion: null });
      await validate(latest, signal);
      fail("Hãy xem lại kết quả kiểm tra trước khi xác nhận.");
    }
  }
  function commit(choice?: { selection: string; previewVersion: string }) {
    if (!job || uncertain) return;
    if (config.rowSelection) {
      if (!choice || !["ready", "invalid"].includes(job.state)) return;
    } else if (
      !job.previewVersion ||
      job.state !== "ready" ||
      job.errorCount ||
      !job.summary?.changed
    )
      return;
    return run(config.rowSelection ? "Đang lưu lựa chọn" : "Đang lưu toàn bộ", async (signal) => {
      const body = { key: crypto.randomUUID(), previewVersion: job.previewVersion, ...choice };
      try {
        const receipt = await http.request<Receipt>(api + "/" + job.id + "/commit", {
          method: "POST",
          body,
          signal,
          retryOnUnauthorized: false,
        });
        const result = { ...job, state: "committed", receipt };
        if (!receiptOf(result)) throw Error();
        update(result, signal);
        finish(true);
      } catch (e) {
        signal.throwIfAborted();
        if (choice && e instanceof AdminHttpError && e.status >= 400 && e.status < 500) {
          if (e.code === "STALE_SHEET") select({ ...job, state: "stale", previewVersion: null });
          throw e;
        }
        if (e instanceof AdminHttpError && [401, 403, 410].includes(e.status)) {
          select({ ...job, previewVersion: null });
          throw e;
        }
        await reconcile(job, signal);
      }
    });
  }
  function cancel() {
    current.current?.abort();
    current.current = null;
    return run("Đang hủy", async (signal) => {
      if (job)
        await http.request(api + "/" + job.id + "/cancel", { method: "POST", body: {}, signal });
      select(undefined);
      ask(undefined);
    });
  }
  return {
    job,
    jobs,
    busy,
    error,
    run,
    resume,
    revalidate: () => job && run("Đang kiểm tra lại", (signal) => validate(job, signal)),
    upload,
    commit,
    cancel,
    uncertain,
    repeat,
    saved,
    lookup: () => job && run("Đang kiểm tra kết quả", (signal) => reconcile(job, signal)),
  };
}
