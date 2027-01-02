import { Review } from "@/features/admin/erp/excel-jobs/Review";
import { webcrypto, createHash } from "node:crypto";
import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ExcelDialog } from "@/features/admin/erp/excel-jobs/Dialog";
import { digest, retry } from "@/features/admin/erp/excel-jobs/client";
import { AdminHttpError } from "@/lib/admin-http";
const ready = {
  kind: "sales",
  id: "one",
  state: "ready",
  size: 4,
  bytes: 4,
  sha256: createHash("sha256").update("abcd").digest("hex"),
  missingParts: [],
  total: 1,
  checked: 1,
  errorRows: 0,
  errorCount: 0,
  summary: { headers: ["SKU"], changed: 1, unchanged: 0 },
  previewVersion: "v1",
};
const data = { rows: [{ row: 2, values: ["001"] }], total: 1 };
const api = "/api/erp/excel-jobs";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
type Options = { rawBody?: Blob; retryOnUnauthorized?: boolean };
function open(
  job: object,
  respond: (path: string, options: Options) => unknown,
  target?: object,
  rowSelection = false,
) {
  vi.stubGlobal("crypto", webcrypto);
  const http = {
    request: async (url: string, options: Options) =>
      url === api ? [job] : respond(url.slice(api.length), options),
  };
  const onSuccess = vi.fn();
  render(
    <ExcelDialog
      http={http as never}
      config={{
        rowSelection,
        partSize: 1,
        maxBytes: 100,
        limits: { sales: 500, stock: 500, prices: 500 },
      }}
      kind={{ ...ready, ...job }.kind as never}
      target={target as never}
      template={async () => new Blob()}
      onSuccess={onSuccess}
    />,
  );
  fireEvent.click(screen.getByText(/Excel/));
  return onSuccess;
}
test("reload sends only missing binary parts, verifies the file and finishes validation", async () => {
  const partial = { ...ready, bytes: 2, state: "uploading", missingParts: [2, 3], summary: null };
  const parts: number[] = [];
  open(partial, (url, opts) => {
    if (url === "/one") return partial;
    if (url.includes("parts")) {
      parts.push(Number(url.split("/")[3][0]));
      expect(opts.rawBody?.type).toBe("application/octet-stream");
      return {
        ...partial,
        state: parts.length === 2 ? "uploaded" : "uploading",
        missingParts: parts.length === 2 ? [] : [3],
      };
    }
    if (url.endsWith("/validate")) return ready;
    return data;
  });
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  for (const bytes of ["abce", "abcd"]) {
    fireEvent.change(await screen.findByLabelText("Tệp Excel"), {
      target: { files: [new File([bytes], "x.xlsx")] },
    });
    if (bytes === "abce") expect(await screen.findByRole("alert")).toHaveTextContent(/đúng tệp/);
  }
  expect(await screen.findByText("001")).toBeVisible();
  expect(parts).toEqual([2, 3]);
});
test("transient requests retry at 1,2,4 seconds only and permission failures stop immediately", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockRejectedValue(new TypeError("network"));
  const result = retry(request, new AbortController().signal).catch((e) => e);
  for (const [n, wait] of [1000, 2000, 4000].entries()) {
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(request).toHaveBeenCalledTimes(n + 1);
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(await result).toBeInstanceOf(TypeError);
  expect(request).toHaveBeenCalledTimes(4);
  request.mockRejectedValue(new AdminHttpError(403, "DENIED", ""));
  await expect(retry(request, new AbortController().signal)).rejects.toHaveProperty("status", 403);
  expect(request).toHaveBeenCalledTimes(5);
});
test("ambiguous commit only reads receipt", async () => {
  let commits = 0;
  open(ready, (url, opts) => {
    if (url === "/one/commit") {
      commits++;
      expect(opts.retryOnUnauthorized).toBe(false);
      throw new TypeError();
    }
    if (url === "/one")
      return commits
        ? {
            ...ready,
            state: "committed",
            receipt: { jobId: "one", count: 1, total: 1, operationId: "op" },
          }
        : ready;
    return data;
  });
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  fireEvent.click(await screen.findByText(/Xác nhận nhập/));
  expect(await screen.findByText(/Đã nhập/)).toBeVisible();
  expect(commits).toBe(1);
});
test("errors page by 50 including related rows and block confirmation", async () => {
  const invalid = { ...ready, state: "invalid", errorRows: 8, errorCount: 51 };
  open(invalid, (url) =>
    url === "/one"
      ? invalid
      : {
          rows: [{ row: 2, relatedRow: 700, message: url.endsWith("=50") ? "Sai mã" : "Sai giá" }],
          total: 51,
        },
  );
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  await screen.findByText("Sai giá");
  fireEvent.click(screen.getByText("Sau"));
  expect(await screen.findByText("Sai mã")).toBeVisible();
  expect(screen.getByText("700")).toBeVisible();
  expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
});
test("unchanged prices cannot commit", async () => {
  const same = {
    ...ready,
    kind: "prices",
    summary: { ...ready.summary, changed: 0, unchanged: 1 },
  };
  open(same, (url) => (url === "/one" ? same : data));
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  expect(await screen.findByText(/Không có thay đổi/)).toBeVisible();
  expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
});
test("stock review retains draft target and identifies split drafts without posting", async () => {
  const target = {
    action: "edit",
    id: "draft",
    revision: 3,
    day: "2026-01-01",
    reason: "Giao đợt hai",
    lines: [],
    notes: "abc",
  };
  const job = { ...ready, kind: "stock", target, summary: { ...ready.summary, documents: 2 } };
  open(job, (url) => (url === "/one" ? job : data), target);
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  expect(await screen.findByText(/2 phiếu nháp/)).toHaveTextContent(/chưa cộng tồn/i);
  expect(screen.getByText(/Giao đợt hai/)).toBeVisible();
});
test("shows progress through successive validation batches and stops at a stale preview", async () => {
  const partial = {
    ...ready,
    state: "validating",
    total: 734,
    checked: 0,
    summary: { phase: "checking" },
  };
  let batches = 0;
  const last = Promise.withResolvers<object>();
  open(partial, (url) => {
    if (url === "/one") return partial;
    if (url.endsWith("/validate"))
      return ++batches === 1 ? { ...partial, checked: 500 } : last.promise;
    return data;
  });
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  expect(await screen.findByText(/Đã kiểm tra 500 \/ 734 dòng/)).toBeVisible();
  last.resolve({ ...partial, state: "stale", summary: null });
  expect(await screen.findByRole("alert")).toHaveTextContent(/đã thay đổi/);
  expect(screen.getByText("Kiểm tra lại")).toBeVisible();
  expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
  expect(batches).toBe(2);
});
test("denied stock split can be cancelled without resubmitting confirmation", async () => {
  const target = {
    action: "edit",
    id: "draft",
    revision: 4,
    day: "2026-12-01",
    lines: [],
    reason: "abc",
    notes: "",
  };
  const split = {
    ...ready,
    kind: "stock",
    target,
    total: 1001,
    summary: { ...ready.summary, documents: 2, changed: 1001 },
  };
  const cancel = vi.fn();
  open(
    split,
    (url) => {
      if (url === "/one") return split;
      if (url.endsWith("/commit"))
        throw new AdminHttpError(403, "DENIED", "Thiếu quyền tạo phiếu.");
      if (url.endsWith("/cancel")) return cancel();
      return data;
    },
    target,
  );
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  fireEvent.click(await screen.findByText(/Xác nhận nhập/));
  expect(await screen.findByRole("alert")).toHaveTextContent("Thiếu quyền");
  expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
  fireEvent.click(screen.getByText("Hủy phiên nhập"));
  expect(await screen.findByLabelText("Tệp Excel")).toBeEnabled();
  expect(cancel).toHaveBeenCalledOnce();
});
test("hashes in bounded slices", async () => {
  const contents = "abcdef".repeat(100000);
  const file = new File([contents], "x.xlsx");
  vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error("whole file read"));
  expect(await digest(file)).toBe(createHash("sha256").update(contents).digest("hex"));
});
test("committed stock links open individual receipt records and Escape returns focus", async () => {
  const ids = ["18c3be96-62c2-4b0a-be99-c941fab5ae02", "ebb22029-f030-4e1f-bacf-3538f4ee3a9a"];
  const job = {
    ...ready,
    kind: "stock",
    state: "committed",
    receipt: { ids, operationId: "op", count: 1, total: 1, jobId: "one" },
  };
  open(job, () => job);
  fireEvent.click(await screen.findByText(/Xem biên nhận/));
  const links = await screen.findAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual(
    ids.map((id) => "/admin/erp/receipts?record=" + id),
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(await screen.findByRole("button", { name: "Nhập Excel" })).toHaveFocus();
});
test("a stale commit clears uncertainty before validation, allowing cancellation if permissions changed", async () => {
  let commits = 0;
  open(ready, (url) => {
    if (url === "/one") return commits ? { ...ready, state: "stale", previewVersion: null } : ready;
    if (url.endsWith("/commit")) {
      commits++;
      throw new AdminHttpError(409, "STALE_SHEET", "Phiên cũ.");
    }
    if (url.endsWith("/validate")) throw new AdminHttpError(403, "DENIED", "Thiếu quyền.");
    return data;
  });
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  fireEvent.click(await screen.findByText(/Xác nhận nhập/));
  expect(await screen.findByRole("alert")).toHaveTextContent("Thiếu quyền");
  expect(screen.queryByText(/Xác nhận nhập/)).toBeNull();
  expect(screen.getByText("Hủy phiên nhập")).toBeEnabled();
  expect(commits).toBe(1);
});
const stockForm = {
  action: "create",
  formId: "new",
  day: "2026-12-31",
  reason: "Đợt một",
  notes: "A",
  lines: [{ itemId: "id", qty: "2" }],
};
const savedReceipt = { jobId: "one", operationId: "op", count: 1, total: 1, ids: ["stock-id"] };
test.each([
  { formId: "different" },
  { notes: "B" },
  { day: "2026-12-30" },
  { reason: "Đợt hai" },
  { lines: [{ itemId: "id", qty: "3" }] },
])(
  "a different stock snapshot opens separately and preserves the current form %o",
  async (delta) => {
    const job = { ...ready, kind: "stock", target: { ...stockForm, ...delta } };
    const saved = open(
      job,
      (url) => (url === "/one" ? job : url.endsWith("/commit") ? savedReceipt : data),
      stockForm,
    );
    fireEvent.click(await screen.findByText(/Mở riêng biểu mẫu đã lưu/));
    expect(await screen.findByText(/giữ nguyên biểu mẫu hiện tại/)).toBeVisible();
    fireEvent.click(await screen.findByText(/Xác nhận nhập/));
    fireEvent.click(await screen.findByText("Hoàn tất"));
    expect(saved).toHaveBeenCalledWith(true);
  },
);
test("lost stock response locks dismissal until lookup and clears the matching draft", async () => {
  const job = { ...ready, kind: "stock", target: stockForm };
  let reads = 0;
  const saved = open(
    job,
    (url) => {
      if (url.endsWith("/commit")) throw new TypeError();
      if (url === "/one") {
        if (++reads === 1) return job;
        if (reads === 2) throw new TypeError();
        return { ...job, state: "committed", receipt: savedReceipt };
      }
      return data;
    },
    stockForm,
  );
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  fireEvent.click(await screen.findByText(/Xác nhận nhập/));
  await screen.findByText(/Tra cứu kết quả/);
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(screen.getByText(/Tra cứu kết quả/));
  fireEvent.click(await screen.findByText("Hoàn tất"));
  expect(saved).toHaveBeenCalledWith(false);
});

test("review selects only new rows, scoped updates span pages and preserve unrelated selections", async () => {
  const j = { ...ready, kind: "items", total: 53, checked: 53 };
  const rows = Array.from({ length: 53 }, (_, i) => ({
    row: i + 2,
    action: i === 0 ? "create" : i === 52 ? "error" : "update",
    values: ["SP-" + i, "Vở"],
    diff: [],
  }));
  open(j, (path) => (path === "/one/review" ? { rows, token: "test" } : j), undefined, true);
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  expect(((await screen.findByLabelText("Dòng 2")) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("Dòng 3") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByText(/Cập nhật · 51/));
  fireEvent.click(screen.getByLabelText(/Chọn tất cả 51/));
  fireEvent.click(screen.getByText("Sau"));
  expect((screen.getByLabelText("Dòng 53") as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText(/Đã chọn 52\/53/)).toBeTruthy();
  fireEvent.click(screen.getByText(/Lỗi · 1/));
  expect((screen.getByLabelText("Dòng 54") as HTMLInputElement).disabled).toBe(true);
});

test("accentless filter warns about hidden picks and never drops them implicitly", async () => {
  const j = { ...ready, kind: "customers", total: 2, checked: 2 };
  const rows = ["Đặng Yến", "Hà"].map((name, i) => ({
    row: i + 2,
    values: ["KH-" + i, name],
    action: "create",
    diff: [],
  }));
  open(j, (path) => (path === "/one/review" ? { rows, token: "test" } : j), undefined, true);
  fireEvent.click(await screen.findByText(/Tiếp tục/));
  const input = await screen.findByLabelText("Tìm trong tệp");
  fireEvent.change(input, { target: { value: "DANG YEN" } });
  expect(screen.getByText("1 dòng đã chọn")).toBeTruthy();
  expect(screen.getByLabelText("Dòng 2")).toBeTruthy();
  expect(screen.queryByLabelText("Dòng 3")).toBeNull();
  fireEvent.click(screen.getByLabelText(/Chọn tất cả 1/));
  fireEvent.click(screen.getByText("Xóa bộ lọc"));
  expect((screen.getByLabelText("Dòng 3") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByText("Bỏ chọn tất cả"));
  expect((screen.getByText("Xác nhận nhập 0 dòng") as HTMLButtonElement).disabled).toBe(true);
});

test("50k review renders one page, toggles across 1000 pages and sends exact first and last bits", async () => {
  const rows = Array.from({ length: 50000 }, (_, i) => ({
    row: i + 2,
    action: "update",
    values: ["KH-" + (i + 1), "Sách"],
    diff: [],
  }));
  const commit = vi.fn();
  render(
    <Review
      job={{ ...ready, kind: "customers", total: rows.length } as never}
      busy={false}
      refresh={() => undefined}
      commit={commit}
      http={{ request: async () => ({ rows, token: "v2" }) } as never}
    />,
  );
  await screen.findByLabelText("Dòng 2");
  expect(screen.queryByLabelText("Dòng 52")).toBeNull();
  fireEvent.click(screen.getByLabelText(/Chọn tất cả 50000/));
  fireEvent.click(screen.getByLabelText("Dòng 2"));
  fireEvent.change(screen.getByLabelText("Tìm trong tệp"), { target: { value: "KH-50000" } });
  fireEvent.click(screen.getByLabelText("Dòng 50001"));
  fireEvent.click(screen.getByText("Xác nhận nhập 49998 dòng"));
  expect(commit).toHaveBeenCalledWith({
    selection: "e" + "f".repeat(12498) + "7",
    previewVersion: "v2",
  });
}, 15000);
test("filter never splits a multi-line draft", async () => {
  const rows = ["A", "B", "A"].map((k, i) => ({
    row: i + 2,
    action: "create",
    values: [k, "Dòng " + i],
    diff: [],
  }));
  const commit = vi.fn();
  render(
    <Review
      job={ready as never}
      busy={false}
      refresh={() => undefined}
      commit={commit}
      http={{ request: async () => ({ rows, token: "v2" }) } as never}
    />,
  );
  fireEvent.click(await screen.findByText("Bỏ chọn tất cả"));
  fireEvent.change(screen.getByLabelText("Tìm trong tệp"), { target: { value: "Dòng 0" } });
  fireEvent.click(screen.getByLabelText("Dòng 2"));
  expect(screen.getByText("1 dòng đã chọn")).toBeTruthy();
  fireEvent.click(screen.getByText("Xác nhận nhập 2 dòng"));
  expect(commit).toHaveBeenCalledWith({ selection: "5", previewVersion: "v2" });
});
