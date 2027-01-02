import { useEffect, useState, useMemo } from "react";
import { Button } from "../../shared/ui/primitives";
import { AdminHttpError, type AdminHttpClient } from "@/lib/admin-http";
import { api, type Job } from "./client";
const labels = { create: "Thêm mới", update: "Cập nhật", same: "Không đổi", error: "Lỗi" };
type Row = {
  row: number;
  action: keyof typeof labels;
  values: string[];
  code?: string;
  error?: string;
  diff: { field: string; before: string; after: string }[];
};
type Plan = { rows: Row[]; token: string; vat: number | null };
type Props = {
  http: AdminHttpClient;
  job: Job;
  busy: boolean;
  commit: (choice: { selection: string; previewVersion: string }) => void;
  refresh: () => Promise<void> | undefined;
};
const eligible = (r: Row) => r.action === "create" || r.action === "update";
const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("đ", "d");
function mask(rows: Row[], picked: Set<number>) {
  const bytes = Array<number>(Math.ceil(rows.length / 4)).fill(0);
  rows.forEach((r, i) => {
    if (picked.has(r.row)) bytes[i >> 2] |= 1 << (i % 4);
  });
  return bytes.map((n) => n.toString(16)).join("");
}
const format = (v: string, field: string) =>
  (field === "Giá riêng" || field === "Giá mặc định") && /^\d+(?:[.,]\d+)?$/.test(v)
    ? field === "Giá riêng" && Number(v) === 0
      ? "Mặc định"
      : Number(v.replace(",", ".")).toLocaleString("vi-VN", { maximumFractionDigits: 4 }) + " đ"
    : field !== "Loại khách"
      ? v || "—"
      : ({ company: "Công ty", bookstore: "Nhà sách", individual: "Cá nhân" }[v] ?? (v || "—"));
export function Review({ http, job, busy, commit, refresh }: Props) {
  const [plan, set] = useState<Plan>();
  const [picked, choose] = useState(new Set<number>());
  const [query, search] = useState(""),
    [filter, apply] = useState(""),
    [page, go] = useState(0);
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  const sales = job.kind === "sales",
    stock = job.kind === "stock";
  useEffect(() => {
    const c = new AbortController();
    http.request<Plan>(api + "/" + job.id + "/review", { signal: c.signal }).then(
      (data) => {
        if (c.signal.aborted) return;
        set(data);
        choose(new Set(data.rows.filter((r) => r.action === "create").map((r) => r.row)));
      },
      (e) => {
        if (!c.signal.aborted)
          fail(e instanceof AdminHttpError ? e.message : "Không tải được bản duyệt.");
      },
    );
    return () => c.abort();
  }, [http, job.id, attempt]);
  const index = useMemo(() => {
    const counts = { create: 0, update: 0, error: 0, same: 0 };
    const text = plan?.rows.map((r) => {
      counts[r.action]++;
      return fold([r.code, ...r.values].join(" "));
    });
    return { counts, text };
  }, [plan]);
  const filtered = useMemo(() => {
    const q = fold(query.trim());
    return (
      plan?.rows.filter(
        (r, i) => (!filter || r.action === filter) && (!q || index.text?.[i].includes(q)),
      ) ?? []
    );
  }, [index, filter, query, plan]);
  const options = useMemo(() => filtered.filter(eligible), [filtered]);
  const count = useMemo(
    () => options.reduce((n, r) => n + Number(picked.has(r.row)), 0),
    [picked, options],
  );
  const { updates, docs } = useMemo(() => {
    let updates = 0;
    const groups = new Set<string>();
    for (const r of plan?.rows ?? [])
      if (picked.has(r.row)) {
        if (r.action === "update") updates++;
        if (sales) groups.add(r.values[0]);
      }
    return { updates, docs: groups.size };
  }, [picked, plan, sales]);
  const hidden = picked.size - count;
  if (error)
    return (
      <div role="alert">
        {error}{" "}
        <Button
          onClick={async () => {
            await refresh();
            fail("");
            retry(attempt + 1);
          }}
        >
          Kiểm tra lại
        </Button>
      </div>
    );
  if (!plan) return <p role="status">Đang đối chiếu dữ liệu…</p>;
  const { rows, token } = plan;
  const toggle = (targets: Row[], on: boolean) => {
    const groups = new Set(targets.map((r) => r.values[0]));
    const next = new Set(picked);
    for (const r of sales ? rows.filter((r) => groups.has(r.values[0]) && eligible(r)) : targets) {
      if (on) next.add(r.row);
      else next.delete(r.row);
    }
    choose(next);
  };
  const manual = job.target?.lines.length ?? 0;
  return (
    <section className="excel-review" aria-label="Duyệt dữ liệu Excel">
      <div className="excel-filters">
        {["", ...Object.keys(labels)].map((k) => (
          <Button
            key={k}
            aria-pressed={filter === k}
            onClick={() => {
              apply(k);
              go(0);
            }}
          >
            {k ? labels[k as keyof typeof labels] : "Tất cả"} ·{" "}
            {k ? index.counts[k as keyof typeof labels] : rows.length}
          </Button>
        ))}
        <input
          type="search"
          placeholder="Tìm mã, tên, không cần dấu…"
          aria-label="Tìm trong tệp"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            go(0);
          }}
        />
      </div>
      <div className="excel-summary">
        <label>
          <input
            type="checkbox"
            ref={(el) => {
              if (el) el.indeterminate = count > 0 && count < options.length;
            }}
            checked={!!count && count === options.length}
            disabled={busy || !options.length}
            onChange={(e) => toggle(options, e.target.checked)}
          />{" "}
          Chọn tất cả {options.length} dòng hợp lệ{query || filter ? " theo bộ lọc" : ""} trên mọi
          trang
        </label>
        <Button disabled={busy || !picked.size} onClick={() => choose(new Set())}>
          Bỏ chọn tất cả
        </Button>
      </div>
      {sales && (
        <p>Chọn một dòng sẽ chọn cả nhóm phiếu, kể cả dòng ngoài bộ lọc. Chỉ tạo nháp mới.</p>
      )}
      {job.kind === "prices" && <p>0 dùng giá mặc định · X ngừng bán cho khách này.</p>}
      {plan.vat != null && <p>VAT khi bật mới là {plan.vat}%. Giữ nguyên thuế suất đã bật.</p>}
      <div className="erp-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Chọn</th>
              <th>Dòng</th>
              <th>Trạng thái</th>
              <th>Dữ liệu Excel</th>
              <th>Thay đổi dự kiến</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(page * 50, page * 50 + 50).map((r) => (
              <tr key={r.row} data-picked={picked.has(r.row)}>
                <td data-label="Chọn">
                  <input
                    type="checkbox"
                    aria-label={"Dòng " + r.row}
                    aria-describedby={"review-status-" + r.row + " review-cell-" + r.row}
                    checked={picked.has(r.row)}
                    disabled={busy || !eligible(r)}
                    onChange={(e) => toggle([r], e.target.checked)}
                  />
                </td>
                <td data-label="Dòng">{r.row}</td>
                <td id={"review-status-" + r.row} data-label="Trạng thái">
                  <span className={"x-" + r.action}>{labels[r.action]}</span>
                </td>
                <td id={"review-cell-" + r.row} data-label="Dữ liệu">
                  <strong>
                    {r.values[0]} {r.code && r.code !== r.values[0] && " → " + r.code}
                  </strong>{" "}
                  · {r.values[1] || (job.kind === "prices" ? "Giá mặc định" : "—")}
                  <details>
                    <summary>Chi tiết dòng</summary>
                    {r.values.map((v, i) => (
                      <div key={i}>
                        {job.summary?.headers[i]} · {v || "—"}
                      </div>
                    ))}
                  </details>
                </td>
                <td data-label="Thay đổi">
                  {r.error ||
                    r.diff.map((d) => (
                      <div key={d.field}>
                        {d.field} · <del>{format(d.before, d.field)}</del> →{" "}
                        <strong>{format(d.after, d.field)}</strong>
                      </div>
                    ))}
                  {!r.error &&
                    !r.diff.length &&
                    (r.action === "same"
                      ? "Giữ nguyên"
                      : sales
                        ? r.values.slice(2, 7).join(" · ")
                        : stock
                          ? "Nhập " + r.values[1]
                          : "Tạo hồ sơ mới")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!filtered.length && <p>Không có dòng phù hợp.</p>}
      </div>
      {filtered.length > 50 && (
        <div className="excel-filters">
          <Button disabled={!page} onClick={() => go(page - 1)}>
            Trước
          </Button>
          Trang {page + 1}/{Math.ceil(filtered.length / 50)}
          <Button disabled={(page + 1) * 50 >= filtered.length} onClick={() => go(page + 1)}>
            Sau
          </Button>
        </div>
      )}
      {hidden > 0 && (
        <div className="excel-hidden" role="status">
          <span>
            Có <b>{hidden} dòng đã chọn</b> ngoài bộ lọc. Các dòng này vẫn sẽ được nhập.
          </span>
          <Button
            onClick={() => {
              search("");
              apply("");
              go(0);
            }}
          >
            Xóa bộ lọc
          </Button>
        </div>
      )}
      <div className="excel-summary">
        <strong aria-live="polite">
          Đã chọn {picked.size}/{rows.length} dòng ·{" "}
          {sales
            ? docs + " phiếu nháp"
            : stock
              ? manual +
                " dòng nhập tay · " +
                (job.target?.action === "create"
                  ? "Cộng tồn khi lưu"
                  : "Sửa nháp, phiếu tách thêm sẽ cộng tồn")
              : "Thêm " + (picked.size - updates) + " · Cập nhật " + updates}
        </strong>
        <Button
          variant="primary"
          disabled={busy || !picked.size}
          onClick={() => commit({ selection: mask(rows, picked), previewVersion: token })}
        >
          Xác nhận nhập {picked.size} dòng
        </Button>
      </div>
    </section>
  );
}
