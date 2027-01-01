import { SaleBadge } from "../../src/features/admin/erp/sales/SaleBadge";
import { test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as csvFiles from "../../src/features/admin/shared/lib/text";
import { Sales } from "../../src/features/admin/erp/sales";
import { AdminHttpError } from "../../src/lib/admin-http";
const guard = vi.fn((_dirty: boolean) => ({ status: "idle" }));
vi.mock("../../src/features/admin/shared/forms/unsaved-guard", () => ({
  useUnsavedChanges: (dirty: boolean) => guard(dirty),
}));
const request = vi.fn();
let revision = 1;
let fullAccess = false;
const grants = ["sales.view"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: {
      kind: "http",
      userId: "seller",
      principal: { fullAccess, revision, permissions: [...grants] },
    },
    http: { request },
  }),
}));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  request.mockReset();
  revision = 1;
  fullAccess = false;
  grants.splice(0, grants.length, "sales.view");
  vi.restoreAllMocks();
});
const root = "/api/erp/sales-orders";
const slip = {
  id: "12345678-0000-0000-0000-000000000001",
  code: "PGH-01",
  name: "Khách B",
  revision: 2,
  currentRevision: 2,
  customerId: "b",
  customerRevision: 1,
  day: "2026-12-20",
  vat: true,
  vatAmount: "1.52",
  subtotal: "19",
  customerSubtotal: "19",
  total: "20.52",
  words: "Hai mười đồng",
  visible: true,
  status: "confirmed",
  address: "",
  notes: "",
  stock: [],
  lines: [
    {
      id: "private-line",
      itemId: "sku",
      qty: "1",
      price: "19",
      amount: "19",
      priceSource: "default",
      name: "Bút",
      barcode: "BT28",
      unit: "Cây",
    },
  ],
};
function open(client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <Sales />
    </QueryClientProvider>,
  );
}
test.each([true, false])(
  "X blocks even with manual price permission (%s) and never substitutes a default",
  async (allowed) => {
    grants.push("sales.create");
    if (allowed) grants.push("sales.price_override");
    request.mockImplementation(async (path) => {
      if (path.startsWith(root + "/customers"))
        return { rows: [{ name: "Khách A", id: "a", revision: 1, vat: 1 }] };
      if (path.startsWith(root + "/items"))
        return { rows: [{ id: "sku", name: "Bút", barcode: "BT28", unit: "Cây" }] };
      if (path === root + "/quotes")
        return { rows: [{ itemId: "sku", customerId: "a", source: "manual", price: null }] };
      return { rows: [] };
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByText("Lập phiếu"));
    await user.click(screen.getByLabelText("Tìm khách hàng"));
    for (const [label, option] of [
      ["Tìm khách hàng", /Khách A/],
      ["Tìm sản phẩm", /Bút/],
    ] as const) {
      if (label === "Tìm sản phẩm") await user.click(screen.getByLabelText(label));
      const target = await screen.findByRole("button", { name: option });
      expect(fireEvent.pointerDown(target, { pointerType: "touch" })).toBe(false);
      expect(screen.getByLabelText(label)).toHaveFocus();
      fireEvent.pointerUp(target, { pointerType: "touch" });
      fireEvent.click(target);
    }
    expect(screen.getByLabelText("Tìm khách hàng")).toHaveValue("Khách A");
    expect(screen.getByLabelText("Tìm sản phẩm")).toHaveValue("Bút");
    await user.click(screen.getByText("Thêm dòng"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Không bán/);
    expect(screen.queryByLabelText(/Đơn giá dòng 1/)).toBeNull();
  },
);

test("read only and no ERP 401 replay", async () => {
  request.mockRejectedValue(new AdminHttpError(401, "UNAUTHENTICATED", "Đăng nhập lại"));
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("Đăng nhập lại");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1].retryOnUnauthorized).toBe(false);
  expect(screen.queryByText("Lập phiếu")).toBeNull();
});
test("keyboard entry, customer switch retains quote, preview, frozen retry across remount", async () => {
  grants.push("sales.create", "sales.print");
  const user = userEvent.setup();
  const attempts: unknown[] = [];
  request.mockImplementation(async (path, opts) => {
    expect(opts.retryOnUnauthorized).toBe(false);
    if (path.startsWith(root + "/customers"))
      return {
        rows: [
          { name: "Khách A", id: "a", revision: 1, vat: 1 },
          { name: "Khách B", id: "b", revision: 1, vat: 1 },
        ],
      };
    if (path.startsWith(root + "/items"))
      return { rows: [{ id: "sku", name: "Bút", barcode: "BT28", unit: "Cây" }] };
    if (path === root + "/quotes")
      return {
        rows: [
          {
            itemId: "sku",
            price: "19",
            token: "private-proof",
            source: "default",
            customerId: "a",
          },
        ],
      };
    if (path === root + "/reconcile") return { saved: null };
    if (path === root + "/preview") return slip;
    if (path === root && opts.body) {
      attempts.push(opts.body);
      if (attempts.length === 1) throw new Error("private");
      return { id: slip.id, revision: 2 };
    }
    if (path.startsWith(root + "/" + slip.id)) return slip;
    return { rows: [] };
  });
  const client = new QueryClient();
  const page = open(client);
  await user.click(await screen.findByText("Lập phiếu"));
  await user.click(screen.getByLabelText("Tìm khách hàng"));
  await user.click(await screen.findByRole("button", { name: /Khách A/ }));
  await user.click(screen.getByLabelText("Tìm sản phẩm"));
  await screen.findByRole("button", { name: /Bút/ });
  await user.keyboard("{Enter}");
  const quantity = screen.getByLabelText("Số lượng");
  await user.clear(quantity);
  await user.type(quantity, "0{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Số lượng/);
  await user.clear(quantity);
  await user.type(quantity, "1{Enter}");
  await screen.findAllByText("19 ₫");
  expect(screen.getByLabelText("Tìm sản phẩm")).toHaveFocus();
  client.removeQueries({ queryKey: ["bibi-admin"] });
  revision++;
  grants.reverse();
  page.rerender(
    <QueryClientProvider client={client}>
      <Sales />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Xem lại phiếu")).toBeTruthy();
  expect(screen.getAllByText("19 ₫").length).toBeGreaterThan(0);
  await user.click(screen.getByLabelText("Tìm khách hàng"));
  await user.click(await screen.findByRole("button", { name: /Khách B/ }));
  expect(screen.getByText(/giữ giá/i)).toBeTruthy();
  await user.click(screen.getByText("Xem lại phiếu"));
  expect(await screen.findByText(/Hai mười đồng/)).toBeTruthy();
  expect(guard).toHaveBeenLastCalledWith(true);
  expect(attempts).toHaveLength(0);
  expect(screen.queryByLabelText("Lý do")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
  await screen.findByText(/Chưa rõ kết quả/);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    key: expect.any(String),
    form: {
      customerId: "b",
      lines: [expect.objectContaining({ quote: "private-proof", qty: "1" })],
    },
  });
  page.unmount();
  open(client);
  expect(screen.queryByText("Thử lại lệnh cũ")).toBeNull();
  await user.click(await screen.findByText("Kiểm tra kết quả"));
  expect(attempts).toHaveLength(1);
  await user.click(await screen.findByText("Thử lại lệnh cũ"));
  await screen.findByRole("heading", { name: "PGH-01" });
  expect(attempts[1]).toEqual(attempts[0]);
  expect(document.body.textContent).not.toContain("private");
});
test("print retry fetches only the pinned revision and omits VAT when off", async () => {
  grants.push("sales.print");
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  let tries = 0;
  request.mockImplementation(async (path) => {
    if (path === root + "/" + slip.id + "/print?revision=2") {
      if (++tries === 1) throw new Error("network");
      return { ...slip, vat: false, total: "19", words: "Mười chín đồng" };
    }
    if (path.startsWith(root + "/" + slip.id)) return slip;
    return { rows: [slip] };
  });
  open();
  fireEvent.click(await screen.findByText("PGH-01"));
  fireEvent.click(await screen.findByText("In A4"));
  fireEvent.click(await screen.findByText("Thử in lại"));
  const paper = (await screen.findByTitle("Phiếu giao hàng xem trước")).getAttribute("srcdoc");
  expect(paper).toContain("Mười chín đồng");
  expect(paper).toContain("PHIẾU GIAO HÀNG");
  expect(paper).not.toContain("VAT");
  expect(screen.queryByText("Chỉnh thông tin")).toBeNull();
  expect(print).not.toHaveBeenCalled();
  expect(tries).toBe(2);
  fireEvent.click(screen.getByLabelText("Hiện số phiếu"));
  const preview = () => screen.getByTitle("Phiếu giao hàng xem trước").getAttribute("srcdoc");
  expect(preview()).not.toContain(slip.code);
  fireEvent.click(screen.getByText("Thêm dòng sản phẩm"));
  fireEvent.change(screen.getByLabelText("Sản phẩm dòng 2"), { target: { value: "Sổ tay" } });
  fireEvent.change(screen.getByLabelText("Đơn giá dòng 2"), { target: { value: "15.000" } });
  expect(preview()).toContain("Sổ tay");
  expect(preview()).toContain("15,019");
  expect(slip.lines).toHaveLength(1);
  fireEvent.click(screen.getByText("Khôi phục dữ liệu phiếu"));
  expect(preview()).toEqual(paper);
  expect(request.mock.calls.every(([, o]) => !o.body)).toBe(true);
});

test("confirm rechecks stale quote and requires stock consent without a separate grant", async () => {
  grants.push("sales.confirm");
  const user = userEvent.setup();
  const draft = { ...slip, status: "draft" };
  const posts: unknown[] = [];
  request.mockImplementation(async (path, opts) => {
    if (path === root + "/preview") {
      if (!opts.body.keepPrices)
        throw new AdminHttpError(409, "PRICE_CHANGED", "Giá đổi", [
          { name: "Bút", old: "19", current: "25" },
        ]);
      return {
        ...slip,
        negativeReview: "reviewed-shortage",
        stock: [
          {
            itemId: "sku",
            name: "Bút",
            demand: "1",
            before: "0",
            after: "0.0000",
            shortage: "1.0000",
            short: true,
            requiresOverride: true,
          },
        ],
      };
    }
    if (path === root && opts.body) {
      posts.push(opts.body);
      return { id: slip.id, revision: 3 };
    }
    if (path === root + "/" + slip.id) return draft;
    if (path === root + "/" + slip.id + "?revision=3")
      return { ...slip, revision: 3, currentRevision: 3 };
    return { rows: [draft] };
  });
  open();
  await user.click(await screen.findByText(slip.code));
  await user.click(await screen.findByRole("button", { name: "Xác nhận bán" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("19 ₫ → 25 ₫");
  await user.click(screen.getByText("Giữ giá đã chụp"));
  await screen.findByLabelText(/Vẫn bán đủ số lượng, chỉ trừ tối đa tồn hiện có/);
  expect(screen.getByText(/Thiếu 1/)).toHaveTextContent("Tồn kho 0 → 0");
  expect(screen.queryByText(/tồn âm/)).toBeNull();
  expect(screen.queryByLabelText("Lý do")).toBeNull();
  const submit = screen.getByRole("button", { name: "Xác nhận bán" });
  expect(submit).toBeDisabled();
  await user.click(screen.getByLabelText(/Vẫn bán đủ số lượng, chỉ trừ tối đa tồn hiện có/));
  await user.click(submit);
  expect(await screen.findByText("Đã lưu · Lần 3")).toBeTruthy();
  expect(posts).toEqual([
    expect.objectContaining({
      action: "confirm",
      allowNegative: true,
      negativeReview: "reviewed-shortage",
      reason: "Xác nhận bán · Đã xác nhận số lượng thiếu",
      keepPrices: true,
      id: slip.id,
      revision: 2,
    }),
  ]);
  expect(screen.queryByRole("button", { name: "Xác nhận bán" })).toBeNull();
});
test("historical selection is read-only, clone reuses the pinned line, reprice is explicit", async () => {
  grants.push("sales.edit", "sales.history", "sales.clone", "sales.void");
  const user = userEvent.setup();
  const previous = {
    ...slip,
    revision: 1,
    legacy: true,
    customerSubtotal: "21",
    customerVat: false,
    inferred: ["Địa chỉ"],
  };
  request.mockImplementation(async (path, opts) => {
    if (path === root + "/" + slip.id) return slip;
    if (path.startsWith(root + "/" + slip.id + "/versions")) return { rows: [previous] };
    if (path === root + "/" + slip.id + "?revision=1") return previous;
    if (path === root + "/quotes")
      return {
        rows: [
          { itemId: "sku", price: "21", token: "new-proof", source: "custom", customerId: "b" },
        ],
      };
    if (path === root + "/preview") return { ...slip, revision: 0 };
    if (opts.body) throw new Error();
    return { rows: [slip] };
  });
  open();
  await user.click(await screen.findByText(slip.code));
  await user.click(await screen.findByText("Lịch sử"));
  await user.click(await screen.findByText("Lần 1"));
  expect(await screen.findByText(/C lịch sử khác tổng dòng/)).toBeTruthy();
  expect(screen.getByText(/Suy ra từ dữ liệu gốc/)).toBeTruthy();
  expect(screen.queryByText("Chỉnh sửa")).toBeNull();
  expect(screen.queryByText("Hủy phiếu")).toBeNull();
  await user.click(screen.getByText("Nhân bản"));
  await user.click(screen.getByText("Xem lại phiếu"));
  expect(await screen.findByRole("button", { name: "Lưu bản sao" })).toBeEnabled();
  expect(request.mock.calls.at(-1)?.[1].body).toMatchObject({
    action: "clone",
    id: slip.id,
    revision: 1,
    form: { vat: false, lines: [expect.objectContaining({ source: "private-line" })] },
  });
  await user.click(screen.getByRole("button", { name: "Quay lại" }));
  await user.click(screen.getByText("Áp lại giá"));
  await screen.findByText(/Giá riêng/);
  await user.click(screen.getByText("Xem lại phiếu"));
  expect(request.mock.calls.at(-1)?.[1].body.form.lines[0]).toMatchObject({
    quote: "new-proof",
    copiedFrom: "private-line",
  });
  expect(request.mock.calls.at(-1)?.[1].body.form.lines[0]).not.toHaveProperty("source");
});

test("revoking sales.export discards a pending CSV response", async () => {
  grants.push("sales.export");
  const download = vi.spyOn(csvFiles, "downloadBlob").mockImplementation(() => {});
  const pending = Promise.withResolvers<{ rows: (typeof slip)[] }>();
  request.mockImplementation(async (url: string) =>
    url.includes("export=1") ? pending.promise : { rows: [slip] },
  );
  const client = new QueryClient();
  const page = open(client);
  fireEvent.click(await screen.findByText("Xuất CSV trang này"));
  const signal = request.mock.calls.at(-1)![1].signal;
  grants.pop();
  revision++;
  page.rerender(
    <QueryClientProvider client={client}>
      <Sales />
    </QueryClientProvider>,
  );
  expect(signal.aborted).toBe(true);
  pending.resolve({ rows: [slip] });
  await screen.findByText(slip.code);
  expect(screen.queryByText("Xuất CSV trang này")).toBeNull();
  expect(download).not.toHaveBeenCalled();
});

test("changing the customer filter discards a late CSV response", async () => {
  grants.push("sales.export");
  const download = vi.spyOn(csvFiles, "downloadBlob").mockImplementation(() => {});
  const pending = Promise.withResolvers<{ rows: (typeof slip)[] }>();
  request.mockImplementation(async (url: string) => {
    if (url.includes("export=1")) return pending.promise;
    if (url.includes("/customer-options")) return { rows: [{ id: "a", code: "KH01", name: "An" }] };
    return { rows: [slip] };
  });
  open();
  fireEvent.click(await screen.findByText("Xuất CSV trang này"));
  fireEvent.change(screen.getByLabelText("Khách hàng"), { target: { value: "An" } });
  fireEvent.click(await screen.findByRole("button", { name: /An.*KH01/ }));
  await waitFor(() => expect(request.mock.calls.at(-1)![0]).toContain("customerId=a"));
  pending.resolve({ rows: [slip] });
  await screen.findByText("Xuất CSV trang này");
  expect(download).not.toHaveBeenCalled();
});

test("exact customer filter resets paging and shares its criteria with CSV", async () => {
  grants.push("sales.export");
  request.mockImplementation(async (url: string) =>
    url.includes("/customer-options")
      ? {
          rows: [
            { id: "a", code: "KH01", name: "An" },
            { id: "b", code: "KH02", name: "An" },
          ],
          more: false,
        }
      : { rows: [slip], total: 30, more: true },
  );
  open();
  const selected = () => new URL(request.mock.calls.at(-1)![0], "http://localhost").searchParams;
  fireEvent.click(await screen.findByRole("button", { name: "Trang sau" }));
  await waitFor(() => expect(selected().get("offset")).toBe("25"));
  fireEvent.change(screen.getByLabelText("Khách hàng"), { target: { value: "An" } });
  fireEvent.click(await screen.findByRole("button", { name: /An.*KH02/ }));
  await waitFor(() => expect(selected().get("customerId")).toBe("b"));
  expect(selected().get("offset")).toBe("0");
  request.mockRejectedValueOnce(new Error("revoked"));
  fireEvent.click(await screen.findByText("Xuất CSV trang này"));
  await screen.findByText(/Không thể xuất CSV/);
  expect(selected().get("customerId")).toBe("b");
  expect(selected().get("export")).toBe("1");
  fireEvent.click(screen.getByRole("button", { name: "Bỏ lọc khách hàng" }));
  await waitFor(() => expect(selected().has("customerId")).toBe(false));
});

test("only void requires a reason and the list filter survives detail", async () => {
  grants.push("sales.hide", "sales.void");
  request.mockImplementation(async (path) => (path.includes("?") ? { rows: [slip] } : slip));
  open();
  fireEvent.change(screen.getByLabelText("Tìm phiếu"), { target: { value: "PGH" } });
  fireEvent.click(await screen.findByText(slip.code));
  await screen.findByText("Hủy phiếu");
  expect(screen.queryByText("Ẩn phiếu")).toBeNull();
  fireEvent.click(await screen.findByText("Hủy phiếu"));
  expect(await screen.findByLabelText("Lý do")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Hủy phiếu" })).toBeDisabled();
  fireEvent.click(screen.getByText("Quay lại"));
  fireEvent.click(await screen.findByText("Danh sách"));
  expect(screen.getByLabelText("Tìm phiếu")).toHaveValue("PGH");
});

test("after 401 and reload only the opaque key survives; reconcile never resubmits", async () => {
  grants.push("sales.unhide", "sales.create");
  let writes = 0,
    checks = 0,
    key = "";
  request.mockImplementation(async (path, opts) => {
    if (path === root) {
      writes++;
      key = opts.body.key;
      throw new AdminHttpError(401, "UNAUTHENTICATED", "");
    }
    if (path === root + "/reconcile") {
      expect(opts.body).toEqual({ key });
      if (++checks === 1) return { saved: null };
      return { saved: { id: slip.id, revision: 2 } };
    }
    if (path.startsWith(root + "?")) return { rows: [slip] };
    return { ...slip, visible: false };
  });
  const page = open();
  fireEvent.click(await screen.findByText(slip.code));
  fireEvent.click(await screen.findByText("Hiện lại"));
  await screen.findByText("Quay lại");
  expect(screen.queryByLabelText("Lý do")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hiện lại" }));
  await waitFor(() => expect(writes).toBe(1));
  page.unmount();
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(key);
  open();
  expect(screen.queryByText("Lập phiếu")).toBeNull();
  fireEvent.click(await screen.findByText("Kiểm tra kết quả"));
  expect(await screen.findByText(/Lệnh có thể vẫn đang xử lý/)).toBeTruthy();
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(key);
  expect(screen.queryByText("Lập phiếu")).toBeNull();
  fireEvent.click(screen.getByText("Kiểm tra kết quả"));
  expect(await screen.findByText("Đã lưu · Lần 2")).toBeTruthy();
  expect(sessionStorage.length).toBe(0);
  expect(writes).toBe(1);
});

test("dirty cart asks before local back and can stay", async () => {
  grants.push("sales.create");
  request.mockResolvedValue({ rows: [] });
  open();
  fireEvent.click(screen.getByText("Lập phiếu"));
  fireEvent.change(screen.getByLabelText("Ghi chú"), { target: { value: "Đang soạn" } });
  fireEvent.click(screen.getByText("Quay lại"));
  fireEvent.click(await screen.findByText("Ở lại"));
  expect(screen.getByLabelText("Ghi chú")).toHaveValue("Đang soạn");
  fireEvent.click(screen.getByText("Quay lại"));
  fireEvent.click(await screen.findByText("Bỏ thay đổi"));
  expect(screen.getByText("Lập phiếu")).toBeTruthy();
});

test("stock conflict shows affected item and refreshes preview without resubmitting", async () => {
  grants.push("sales.confirm");
  let previews = 0,
    writes = 0;
  const stock = [
    {
      name: "Bút đỏ",
      itemId: "sku",
      before: "1",
      after: "0.0000",
      shortage: "1.0000",
      demand: "2",
      requiresOverride: true,
      short: true,
    },
  ];
  request.mockImplementation(async (path) => {
    if (path === root + "/preview") return { ...slip, stock: ++previews > 1 ? stock : [] };
    if (path === root) {
      writes++;
      throw new AdminHttpError(409, "STOCK_CONFLICT", "Thiếu hàng", stock);
    }
    if (path.startsWith(root + "?")) return { rows: [slip] };
    return { ...slip, status: "draft" };
  });
  open();
  fireEvent.click(await screen.findByText(slip.code));
  fireEvent.click(await screen.findByText("Xác nhận bán"));
  expect(await screen.findByText(/Bút đỏ: tồn/)).toBeTruthy();
  fireEvent.click(screen.getByText("Cập nhật tồn và xem lại"));
  expect(
    await screen.findByLabelText(/Vẫn bán đủ số lượng, chỉ trừ tối đa tồn hiện có/),
  ).not.toBeChecked();
  expect(writes).toBe(1);
});

test("conflicting edit remains on its original base across a detail cache refresh", async () => {
  grants.push("sales.edit");
  const client = new QueryClient();
  const previews: number[] = [];
  let latest = 2;
  request.mockImplementation(async (path, opts) => {
    if (path === root + "/preview") {
      previews.push(opts.body.revision);
      return slip;
    }
    if (path === root) {
      latest = 3;
      throw new AdminHttpError(409, "REVISION_CONFLICT", "Xung đột");
    }
    if (path.startsWith(root + "?")) return { rows: [slip] };
    return { ...slip, revision: latest, currentRevision: latest };
  });
  open(client);
  fireEvent.click(await screen.findByText(slip.code));
  fireEvent.click(await screen.findByText("Chỉnh sửa"));
  fireEvent.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await screen.findByText("Bỏ thay đổi và tải lại");
  await client.refetchQueries({ predicate: (q) => q.queryKey.includes("detail") });
  await waitFor(() =>
    expect(
      client.getQueriesData<typeof slip>({ predicate: (q) => q.queryKey.includes("detail") })[0][1]
        ?.revision,
    ).toBe(3),
  );
  await userEvent.click(screen.getByText("Xem lại phiếu"));
  expect(previews).toEqual([2, 2]);
});

test.each([403, 409, 200])(
  "unresolved response %i allows lookup but blocks writes until acknowledged",
  async (status) => {
    grants.push("sales.create", "sales.edit", "sales.hide", "sales.void", "sales.clone");
    sessionStorage.setItem("erp:sale:pending:seller", "opaque");
    let checks = 0;
    request.mockImplementation(async (path) => {
      if (path === root + "/reconcile") {
        checks++;
        if (status !== 200)
          throw new AdminHttpError(
            status,
            status === 403 ? "FORBIDDEN" : "OPERATION_RESULT_EXPIRED",
            "Lỗi",
          );
        return { saved: null };
      }
      if (path.startsWith(root + "?")) return { rows: [slip] };
      return slip;
    });
    open();
    fireEvent.click(await screen.findByText("Kiểm tra kết quả"));
    await waitFor(() => expect(checks).toBe(1));
    expect(sessionStorage.length).toBe(1);
    expect(screen.queryByText("Lập phiếu")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /PGH-01/ }));
    const heading = await screen.findByRole("heading", { name: slip.code });
    expect(heading.nextElementSibling).toHaveTextContent("Đã xác nhận");
    for (const action of ["Chỉnh sửa", "Ẩn phiếu", "Nhân bản", "Hủy phiếu"])
      expect(screen.queryByText(action)).toBeNull();
    fireEvent.click(screen.getByText("Danh sách"));
    fireEvent.click(screen.getByText("Đối soát thủ công"));
    expect(sessionStorage.length).toBe(1);
    const resolve = screen.getByRole("button", { name: "Kết thúc đối soát" });
    expect(resolve).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Tôi đã kiểm tra/));
    fireEvent.click(resolve);
    expect(sessionStorage.length).toBe(0);
    expect(screen.getByText("Lập phiếu")).toBeTruthy();
    expect(request.mock.calls.some(([path]) => path === root)).toBe(false);
  },
);

test("refreshing the original customer retains order VAT without toggle permission", async () => {
  grants.push("sales.edit");
  request.mockImplementation(async (path) => {
    if (path.startsWith(root + "/customers"))
      return { rows: [{ id: "b", name: "Tên mới", revision: 3, vat: 0, address: "Mới" }] };
    if (path.startsWith(root + "?")) return { rows: [slip] };
    return slip;
  });
  open();
  fireEvent.click(await screen.findByText(slip.code));
  fireEvent.click(await screen.findByText("Chỉnh sửa"));
  fireEvent.click(screen.getByLabelText("Tìm khách hàng"));
  fireEvent.click(await screen.findByRole("button", { name: /Tên mới/ }));
  expect(screen.getByLabelText("Tính VAT 8%")).toBeDisabled();
  expect(screen.getByLabelText("Tính VAT 8%")).toBeChecked();
  fireEvent.click(screen.getByText("Xem lại phiếu"));
  await waitFor(() =>
    expect(
      request.mock.calls.find(([url]) => url === root + "/preview")?.[1].body.form,
    ).toMatchObject({ vat: true, customerRevision: 3, address: "Mới" }),
  );
});

test.each([null, {}, { id: slip.id, revision: 0 }, { id: "bad", revision: 1 }])(
  "invalid save and reconciliation pins retain the operation key: %j",
  async (response) => {
    grants.push("sales.unhide", "sales.create");
    let checks = 0;
    request.mockImplementation(async (path) => {
      if (path === root) return response;
      if (path === root + "/reconcile")
        return { saved: ++checks === 1 ? response : { id: slip.id, revision: 3 } };
      if (path.startsWith(root + "?")) return { rows: [slip] };
      return { ...slip, visible: false };
    });
    open();
    fireEvent.click(await screen.findByText(slip.code));
    fireEvent.click(await screen.findByText("Hiện lại"));
    await screen.findByText("Quay lại");
    expect(screen.queryByLabelText("Lý do")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hiện lại" }));
    await screen.findByText(/Chưa rõ kết quả/);
    const key = request.mock.calls.find(([p]) => p === root)![1].body.key;
    for (let i = 0; i < 2; i++) {
      await waitFor(() => expect(screen.getByText("Kiểm tra kết quả")).toBeEnabled());
      expect(sessionStorage.getItem("erp:sale:pending:seller")).toBe(key);
      expect(screen.queryByText(/Đã lưu/)).toBeNull();
      fireEvent.click(screen.getByText("Kiểm tra kết quả"));
      await waitFor(() => expect(checks).toBe(i + 1));
    }
    await screen.findByText("Đã lưu · Lần 3");
    expect(sessionStorage.length).toBe(0);
    expect(request.mock.calls.filter(([p]) => p === root)).toHaveLength(1);
  },
);

test("sales table sends date, VAT, sort and page size to the server", async () => {
  request.mockResolvedValue({ rows: [slip], total: 1 });
  open();
  await screen.findByText(slip.code);
  fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2026-12-01" } });
  fireEvent.change(screen.getByLabelText("Lọc VAT"), { target: { value: "yes" } });
  fireEvent.click(await screen.findByRole("button", { name: "Mã phiếu" }));
  fireEvent.change(await screen.findByLabelText("Số dòng mỗi trang"), { target: { value: "10" } });
  const q = new URL(request.mock.calls.at(-1)![0], "https://example.test").searchParams;
  expect(Object.fromEntries(q)).toMatchObject({
    from: "2026-12-01",
    vat: "yes",
    sort: "code",
    limit: "10",
    offset: "0",
  });
});

test("sales opens its scoped Excel importer", async () => {
  grants.push("sales.create", "sales.import");
  request.mockResolvedValue({ items: [], rows: [], total: 0 });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Import Excel" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent("Chỉ tạo mới");
});

import { stockHints, cart, type Form } from "../../src/features/admin/erp/sales/model";
test("duplicate SKU consumes shared availability and VAT changes per slip", () => {
  const form = {
    vat: true,
    vatRate: 10,
    lines: [1, 2].map(() => ({ itemId: "a", onHand: "10.0000", qty: "6", price: "100" })),
  } as Form;
  expect(stockHints(form.lines)).toEqual(["Tồn kho 10 · Thiếu 2", "Tồn kho 10 · Thiếu 2"]);
  expect(cart(form)?.total).toBe("1320.0000000000");
  expect(cart({ ...form, vat: false })?.total).toBe("1200.0000000000");
});

test.each([true, false])(
  "new sale with confirm grant %s submits once without a required review",
  async (confirm) => {
    grants.push("sales.create");
    if (confirm) grants.push("sales.confirm");
    const writes: unknown[] = [];
    request.mockImplementation(async (path, options) => {
      if (path.startsWith(root + "/customers"))
        return { rows: [{ name: "Khách B", id: "b", revision: 1, vat: 1 }] };
      if (path.startsWith(root + "/items"))
        return { rows: [{ id: "sku", name: "Bút", unit: "Cây" }] };
      if (path === root + "/quotes")
        return {
          rows: [
            { itemId: "sku", customerId: "b", source: "default", token: "quote", price: "19" },
          ],
        };
      if (path === root + "/preview" && confirm)
        return { ...slip, stock: [{ requiresOverride: true }], negativeReview: "review-proof" };
      if (path.startsWith(root + "?")) return { rows: [] };
      if (path === root) {
        writes.push(options.body);
        return { id: slip.id, revision: 1 };
      }
      return { ...slip, status: confirm ? "confirmed" : "draft", revision: 1, currentRevision: 1 };
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByText("Lập phiếu"));
    await user.click(screen.getByLabelText("Tìm khách hàng"));
    await user.click(await screen.findByRole("button", { name: /Khách B/ }));
    await user.click(screen.getByLabelText("Tìm sản phẩm"));
    await user.click(await screen.findByRole("button", { name: /Bút/ }));
    await user.click(screen.getByText("Thêm dòng"));
    await screen.findByLabelText("SL dòng 1");
    if (!confirm) expect(screen.queryByRole("button", { name: "Tạo phiếu" })).toBeNull();
    await user.click(screen.getByRole("button", { name: confirm ? "Tạo phiếu" : "Lưu nháp" }));
    await screen.findByText("Đã lưu · Lần 1");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      action: "create",
      reason: confirm ? "Tạo phiếu bán" : "Lưu nháp",
    });
    if (confirm)
      expect(writes[0]).toMatchObject({
        confirmNow: true,
        allowNegative: true,
        negativeReview: "review-proof",
      });
    else expect(writes[0]).not.toHaveProperty("confirmNow");
  },
);

test.each(["list", "detail"])("admin reviews confirmed order effects from %s", async (source) => {
  fullAccess = true;
  const endpoint = "/api/erp/records/direct";
  const rows = [{ kind: "orders", id: slip.id, revision: slip.revision }];
  request.mockImplementation(async (path, opt) => {
    if (path === endpoint)
      return opt.body.token
        ? { saved: true }
        : {
            token: "proof",
            details: [
              {
                ...slip,
                ...rows[0],
                status: 1,
                vat: slip.vatAmount,
              },
            ],
          };
    if (path === root + "/" + slip.id) return slip;
    return { rows: [slip], total: 1 };
  });
  open();
  await userEvent.click(
    source === "list"
      ? await screen.findByLabelText("Chọn trang hiện tại")
      : await screen.findByText(slip.code),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: source === "list" ? "Xóa (1)" : "Xóa phiếu" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("20,52 ₫");
  expect(dialog).toHaveTextContent("1,52 ₫");
  expect(dialog).toHaveTextContent("Số đơn đã bán giảm 1");
  expect(dialog).toHaveTextContent("Không hoàn hàng vào kho. Tồn kho giữ nguyên.");
  await userEvent.click(screen.getByRole("button", { name: "Xóa vĩnh viễn" }));
  expect(
    request.mock.calls.filter(([path]) => path === endpoint).map(([, opt]) => opt.body),
  ).toEqual([{ rows }, { rows, token: "proof" }]);
  expect(await screen.findByText("Đã xóa 1 phiếu.")).toBeVisible();
});

test("list menu opens a pinned print without writes or edit permission", async () => {
  grants.push("sales.print");
  request.mockImplementation(async (path) =>
    path.endsWith("/print?revision=2") ? slip : { rows: [slip] },
  );
  const user = userEvent.setup();
  open();
  await user.click(await screen.findByRole("button", { name: "Thao tác PGH-01" }));
  expect(screen.queryByRole("menuitem", { name: "Chỉnh sửa" })).toBeNull();
  await user.click(await screen.findByRole("menuitem", { name: "In A4" }));
  await screen.findByTitle("Phiếu giao hàng xem trước");
  expect(request.mock.calls.every(([, o]) => !o.body)).toBe(true);
});

test("batch confirm without delete rights requires shortage acknowledgement and retries the same keys", async () => {
  grants.push("sales.confirm");
  const rows = [slip, { ...slip, id: "second", code: "PGH-02" }].map((s) => ({
    ...s,
    status: "draft",
  }));
  const writes: unknown[] = [];
  request.mockImplementation(async (path, options) => {
    if (path === root + "/batch/preview")
      return {
        rows: [{ stock: [] }, { stock: [{ name: "Sổ", shortage: "2" }], negativeReview: "proof" }],
      };
    if (path === root + "/batch") {
      writes.push(options.body);
      if (writes.length === 1) throw new Error("network");
      return { count: 2 };
    }
    return { rows };
  });
  open();
  fireEvent.click(await screen.findByLabelText("Chọn trang hiện tại"));
  expect(screen.queryByText("Xóa (2)")).toBeNull();
  fireEvent.click(screen.getByText("Đổi trạng thái (2)"));
  const save = await screen.findByText("Xác nhận bán 2 phiếu");
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/Vẫn bán đủ/));
  fireEvent.click(save);
  fireEvent.click(await screen.findByText("Thử lại cùng yêu cầu"));
  expect(await screen.findByText(/Đã cập nhật 2 phiếu/)).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]).toMatchObject({
    action: "confirm",
    rows: [
      { id: slip.id, revision: 2 },
      { id: "second", negativeReview: "proof" },
    ],
  });
});
test("batch void keeps delete separate and sends one mandatory reason", async () => {
  fullAccess = true;
  const rows = [slip, { ...slip, id: "second", code: "PGH-02", status: "draft" }];
  request.mockImplementation(async (path) =>
    path === root + "/batch/preview"
      ? { rows: [{ stock: [] }, { stock: [] }] }
      : path === root + "/batch"
        ? { count: 2 }
        : { rows },
  );
  open();
  fireEvent.click(await screen.findByLabelText("Chọn trang hiện tại"));
  expect(screen.getByText("Xóa (2)")).toBeVisible();
  expect(screen.getAllByText("Bỏ chọn")).toHaveLength(1);
  fireEvent.click(screen.getByText("Đổi trạng thái (2)"));
  const save = await screen.findByText("Hủy 2 phiếu");
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Lý do hủy chung"), { target: { value: "Khách đổi ý" } });
  fireEvent.click(save);
  await screen.findByText(/Đã cập nhật 2 phiếu/);
  expect(request).toHaveBeenCalledWith(
    root + "/batch",
    expect.objectContaining({
      body: expect.objectContaining({ action: "void", reason: "Khách đổi ý" }),
    }),
  );
});

test("order detail can undo cancellation on the original order without a reason or clone", async () => {
  grants.push("sales.void", "sales.confirm");
  const canceled = { ...slip, status: "void" };
  request.mockImplementation(async (path) =>
    path === root + "/preview"
      ? slip
      : path === root
        ? { id: slip.id, revision: 3 }
        : path.includes("?")
          ? { rows: [canceled] }
          : canceled,
  );
  open();
  fireEvent.click(await screen.findByText(slip.code));
  fireEvent.click(await screen.findByRole("button", { name: "Bỏ hủy" }));
  await screen.findByText(/Giữ mã phiếu và lịch sử/);
  expect(screen.queryByLabelText("Lý do")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Bỏ hủy" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      root,
      expect.objectContaining({
        body: expect.objectContaining({ action: "unvoid", id: slip.id, revision: slip.revision }),
      }),
    ),
  );
});

test.each([
  ["draft", true, "Nháp", "warning"],
  ["confirmed", true, "Đã xác nhận", "success"],
  ["confirmed", false, "Đã ẩn", "neutral"],
  ["void", false, "Đã hủy", "error"],
] as const)("sale badge %s visible=%s", (status, visible, label, tone) => {
  render(<SaleBadge status={status} visible={visible} />);
  expect(screen.getByText(label)).toHaveClass("a-badge-" + tone);
});
