import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Prices } from "../../src/features/admin/erp/pages";
import { AdminHttpError } from "../../src/lib/admin-http";
const request = vi.fn();
const grants = ["pricing.view", "sales_items.view", "customers.view", "pricing.update"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: grants } },
    http: { request },
  }),
}));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  request.mockReset();
  grants.splice(3, Infinity, "pricing.update");
});
const matrix = {
  items: [{ id: "private-id", name: "Sổ", defaultPrice: "12.8000", defaultRevision: "5" }],
  customers: [{ id: "kh", code: "KH1", name: "An" }],
  cells: [{ itemId: "private-id", customerId: "kh", generation: "3", price: null }],
};
function open(client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <Prices />
    </QueryClientProvider>,
  );
}
test("read-only matrix distinguishes matching custom and default prices without IDs or history", async () => {
  grants.pop();
  request.mockResolvedValue({ ...matrix, cells: [{ ...matrix.cells[0], price: "12.8000" }] });
  open();
  expect(await screen.findByText("Giá riêng", { selector: "td small" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /₫/ })).toBeNull();
  expect(screen.queryByText("Lịch sử từng ô")).toBeNull();
  expect(document.body.textContent).not.toContain("private-id");
});
test("right drawer groups saved versions only and shows Vietnam time", async () => {
  grants.push("pricing.history");
  request.mockResolvedValue({
    ...matrix,
    history: [
      {
        batch: "1",
        created: "2026-02-01 19:15:00",
        name: "Sổ",
        beforePrice: "X",
        afterPrice: null,
        reason: "Giá mới",
        actor: "A",
      },
    ],
  });
  open();
  fireEvent.click(await screen.findByText("Lịch sử thay đổi"));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveClass("a-modal-right");
  expect(await screen.findByText(/02:15/)).toBeVisible();
  expect(dialog).toHaveTextContent(/Không bán → Mặc định/);
});

test("missing view grants cannot load prices", () => {
  grants.splice(2, 1);
  try {
    open();
    expect(screen.getByRole("alert")).toHaveTextContent("không có quyền");
    expect(request).not.toHaveBeenCalled();
  } finally {
    grants.splice(2, 0, "customers.view");
  }
});
test("reload reconciles actor's prices marker without replaying a write", async () => {
  const key = crypto.randomUUID();
  sessionStorage.setItem("erp-prices:staff", key);
  request.mockImplementation(async (url, opts) =>
    url.endsWith("/reconcile") ? { saved: true } : matrix,
  );
  open();
  fireEvent.click(await screen.findByText("Tra cứu lần lưu"));
  await waitFor(() => expect(sessionStorage.getItem("erp-prices:staff")).toBeNull());
  expect(request).toHaveBeenCalledWith(
    "/api/erp/prices/reconcile",
    expect.objectContaining({ body: { key } }),
  );
});
test("direct editing validates, cancels, then saves X against the observed customer revision", async () => {
  request.mockImplementation(async (_, opts) => (opts.body ? { revision: 4 } : matrix));
  open();
  const cell = () => screen.findByRole("button", { name: /KH1.*₫/ });
  fireEvent.click(await cell());
  expect(screen.queryByRole("dialog")).toBeNull();
  const field = () => screen.getByRole("textbox", { name: /Sửa/ });
  fireEvent.change(field(), { target: { value: "-2" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(screen.getByRole("alert")).toHaveTextContent("không hợp lệ");
  fireEvent.keyDown(field(), { key: "Escape" });
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(await cell());
  fireEvent.change(field(), { target: { value: "x" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  await screen.findByText(/Đã lưu 1/);
  expect(request.mock.calls[1][1].body).toMatchObject({
    customerId: "kh",
    price: "X",
    generation: 3,
    defaultRevision: 5,
  });
});
test("paste is atomic and retry preserves idempotency across remount", async () => {
  let attempts = 0;
  request.mockImplementation(async (_, opts) => {
    if (!opts.body) return matrix;
    if (!attempts++) throw Error("lost");
    return { count: 2 };
  });
  const client = new QueryClient(),
    page = open(client);
  const first = (await screen.findAllByRole("button", { name: /₫/ }))[0];
  const paste = (v: string) => fireEvent.paste(first, { clipboardData: { getData: () => v } });
  paste("25\tbad");
  expect(request).toHaveBeenCalledTimes(1);
  paste("25,5\tX");
  await screen.findByText("Thử lại cùng yêu cầu");
  page.unmount();
  open(client);
  fireEvent.click(await screen.findByText("Thử lại cùng yêu cầu"));
  await screen.findByText(/Đã lưu 2/);
  const bodies = request.mock.calls.map((c) => c[1].body).filter(Boolean);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
});
test("a conflict does not resubmit", async () => {
  request.mockImplementation(async (_, opts) => {
    if (opts.body) throw new AdminHttpError(409, "CONFLICT", "Conflict");
    return matrix;
  });
  open();
  fireEvent.keyDown(await screen.findByRole("button", { name: /KH1.*₫/ }), { key: "x" });
  await screen.findByText(/Giá đã thay đổi/);
  await waitFor(() => expect(request.mock.calls.filter((c) => c[1].body)).toHaveLength(1));
});

test("namesake column buttons distinguish codes only on demand", async () => {
  request.mockResolvedValue({
    ...matrix,
    customers: [
      { id: "a", code: "KH1", name: "An", kind: "company", vat: 8 },
      { id: "b", code: "KH2", name: "An", kind: "individual", vat: 0 },
    ],
  });
  open();
  const headers = await screen.findAllByRole("button", { name: "An" });
  expect(headers).toHaveLength(2);
  fireEvent.click(headers[1]);
  expect(screen.getByRole("tooltip")).toHaveTextContent("KH2");
  fireEvent.keyDown(headers[1], { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("only the matrix pages customers and a focused selection requests its own prices", async () => {
  const extra = { id: "other", name: "Lan", code: "KH2" };
  request.mockImplementation(async (url: string) => {
    const params = new URL(url, "http://localhost").searchParams;
    return {
      ...matrix,
      customerCount: 28,
      itemCount: 68,
      choices: params.get("focus") === "customer" ? [...matrix.customers, extra] : matrix.items,
      customers: params.get("selected") === "other" ? [extra] : matrix.customers,
    };
  });
  open();
  expect(await screen.findByRole("group", { name: "Phân trang khách hàng" })).toBeVisible();
  expect(screen.queryByLabelText("Phân trang sản phẩm")).toBeNull();
  fireEvent.click(screen.getByText("Theo khách hàng"));
  fireEvent.change(await screen.findByLabelText("Khách hàng"), { target: { value: "other" } });
  await waitFor(() => expect(screen.getByLabelText("Khách hàng")).toHaveValue("other"));
  expect(screen.queryByLabelText("Phân trang khách hàng")).toBeNull();
  fireEvent.click(screen.getByText("Theo sản phẩm"));
  expect(await screen.findByRole("combobox", { name: "Sản phẩm" })).toBeVisible();
  expect(screen.queryByLabelText("Phân trang khách hàng")).toBeNull();
});
