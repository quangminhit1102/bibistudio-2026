import { test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Sales } from "../../src/features/admin/erp/sales";
import { AdminHttpError } from "../../src/lib/admin-http";
const request = vi.fn();
const grants = ["sales.view"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "seller", principal: { permissions: grants } },
    http: { request },
  }),
}));
afterEach(() => {
  cleanup();
  request.mockReset();
  grants.splice(1);
  vi.restoreAllMocks();
});
const root = "/api/erp/sales-orders";
const slip = {
  id: "private-order",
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
  await user.click(screen.getByLabelText("Tìm khách hàng"));
  await user.click(await screen.findByRole("button", { name: /Khách B/ }));
  expect(screen.getByText(/giữ giá/i)).toBeTruthy();
  await user.click(screen.getByText("Xem lại phiếu"));
  expect(await screen.findByText(/Hai mười đồng/)).toBeTruthy();
  expect(attempts).toHaveLength(0);
  await user.type(screen.getByLabelText("Lý do"), "Khách đặt");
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
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  const paper = document.querySelector(".sale-paper");
  expect(paper).toHaveTextContent("Mười chín đồng");
  expect(paper).not.toHaveTextContent("VAT");
  expect(tries).toBe(2);
  expect(request.mock.calls.every(([, o]) => !o.body)).toBe(true);
});

test("confirm rechecks stale quote and requires separate stock consent and reason", async () => {
  grants.push("sales.confirm", "stock.override");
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
        stock: [
          {
            itemId: "sku",
            name: "Bút",
            demand: "1",
            before: "0",
            after: "-1",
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
  await user.type(await screen.findByLabelText("Lý do"), "Đã duyệt");
  const submit = screen.getByRole("button", { name: "Xác nhận bán" });
  expect(submit).toBeDisabled();
  await user.click(screen.getByLabelText(/Cho phép tồn âm/));
  await user.click(submit);
  expect(await screen.findByText("Đã lưu · Lần 3")).toBeTruthy();
  expect(posts).toEqual([
    expect.objectContaining({
      action: "confirm",
      allowNegative: true,
      reason: "Đã duyệt",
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
  expect(await screen.findByRole("button", { name: "Lưu bản sao" })).toBeDisabled();
  expect(request.mock.calls.at(-1)?.[1].body).toMatchObject({
    action: "clone",
    id: slip.id,
    revision: 1,
    form: { lines: [expect.objectContaining({ source: "private-line" })] },
  });
  await user.click(screen.getByRole("button", { name: "Quay lại" }));
  await user.click(screen.getByText("Áp lại giá"));
  await screen.findByText(/Giá riêng/);
  await user.click(screen.getByText("Xem lại phiếu"));
  expect(request.mock.calls.at(-1)?.[1].body.form.lines[0]).toMatchObject({ quote: "new-proof" });
  expect(request.mock.calls.at(-1)?.[1].body.form.lines[0]).not.toHaveProperty("source");
});
