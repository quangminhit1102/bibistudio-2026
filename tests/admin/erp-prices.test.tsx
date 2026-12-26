import userEvent from "@testing-library/user-event";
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
test("review and reset send the observed price versions; conflicts cannot be resubmitted", async () => {
  request
    .mockResolvedValueOnce({
      items: [
        { id: "item", name: "Sổ", barcode: "BT28", defaultPrice: "123.0000", defaultRevision: "4" },
      ],
      customers: [{ id: "customer", name: "Cửa hàng", code: "KH1" }],
      cells: [{ itemId: "item", customerId: "customer", generation: "2", price: "456.0000" }],
    })
    .mockRejectedValueOnce(new AdminHttpError(409, "CONFLICT", "Conflict"));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Prices />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /456 ₫/ }));
  fireEvent.click(screen.getByText(/Dùng mặc định/));
  fireEvent.change(screen.getByLabelText("Lý do"), { target: { value: "Hết ưu đãi" } });
  fireEvent.click(screen.getByText("Xem và lưu"));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Lưu"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Dữ liệu đã thay đổi");
  expect(screen.getByText("Lưu")).toBeDisabled();
  expect(request).toHaveBeenLastCalledWith("/api/erp/prices", {
    method: "POST",
    retryOnUnauthorized: false,
    body: expect.objectContaining({
      itemId: "item",
      customerId: "customer",
      generation: 2,
      defaultRevision: 4,
      price: "0",
      reason: "Hết ưu đãi",
    }),
  });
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
test("decimal batch is reviewed, then retried exactly after a lost response and route remount", async () => {
  const client = new QueryClient();
  let attempts = 0;
  request.mockImplementation(async (_, opts) => {
    if (!opts.body) return matrix;
    if (++attempts === 1) throw new Error("private details");
    return { count: 2 };
  });
  const page = open(client);
  const buttons = await screen.findAllByRole("button", { name: /12,8 ₫/ });
  expect(buttons[1]).toHaveAccessibleName(/KH1.*Mặc định/);
  expect(request.mock.calls[0][1].retryOnUnauthorized).toBe(false);
  fireEvent.click(buttons[0]);
  const input = screen.getByLabelText(/Giá \(₫\)/);
  for (const value of ["0", "1000000000.0001", "1.00001", "1e3"]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText("Thêm vào bản nháp")).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "7,1256" } });
  fireEvent.click(screen.getByText("Thêm vào bản nháp"));
  fireEvent.click(buttons[1]);
  fireEvent.change(screen.getByLabelText(/Giá \(₫\)/), { target: { value: "0.0001" } });
  fireEvent.change(screen.getByLabelText("Lý do"), { target: { value: "Tháng mới" } });
  fireEvent.click(screen.getByText("Xem và lưu"));
  expect(screen.getByRole("dialog")).toHaveTextContent("7,1256 ₫");
  expect(screen.getByRole("dialog")).toHaveTextContent("0,0001 ₫");
  const confirm = screen.getByText("Lưu");
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(await screen.findByRole("alert")).toHaveTextContent("Chưa rõ kết quả");
  expect(attempts).toBe(1);
  const sent = request.mock.calls[1][1];
  expect(sent.body.changes).toEqual([
    expect.objectContaining({ price: "7.1256", customerId: null }),
    expect.objectContaining({
      price: "0.0001",
      customerId: "kh",
      generation: 3,
      defaultRevision: 5,
    }),
  ]);
  page.unmount();
  open(client);
  fireEvent.click(await screen.findByText("Thử lại cùng yêu cầu"));
  expect(await screen.findByRole("status")).toHaveTextContent("Đã lưu 2");
  expect(request.mock.calls.filter(([, o]) => o.body).map(([, o]) => o)).toEqual([sent, sent]);
});
test("read-only matrix distinguishes matching custom and default prices without IDs or history", async () => {
  grants.pop();
  request.mockResolvedValue({ ...matrix, cells: [{ ...matrix.cells[0], price: "12.8000" }] });
  open();
  expect(await screen.findByText("Giá riêng", { selector: "td small" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /₫/ })).toBeNull();
  expect(screen.queryByText("Lịch sử từng ô")).toBeNull();
  expect(document.body.textContent).not.toContain("private-id");
});
test("reset review and shortcut reflect the staged default; history is permission gated", async () => {
  grants.push("pricing.history");
  request.mockResolvedValue({
    ...matrix,
    cells: [{ ...matrix.cells[0], price: "14.0000" }],
    history: [
      {
        name: "Sổ",
        skuCode: "M1",
        customerName: "An",
        code: null,
        beforePrice: "1.2000",
        afterPrice: null,
        reason: "Hết ưu đãi",
        actor: "Minh",
      },
    ],
  });
  open();
  fireEvent.click(await screen.findByText("Lịch sử từng ô"));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /KH1.*14 ₫/ }));
  await screen.findByText(/Minh/);
  expect(request.mock.calls[1][0]).toBe(
    "/api/erp/prices/history?itemId=private-id&customerId=kh&offset=0",
  );
  expect(screen.getByRole("dialog").querySelector("summary")).toHaveTextContent("Minh");
  expect(screen.getByRole("dialog")).toHaveTextContent("Sổ M1 · An");
  expect(screen.getByRole("dialog")).toHaveTextContent("1,2 ₫ → Mặc định");
  fireEvent.click(screen.getByLabelText("Đóng"));
  fireEvent.click(screen.getByText("Lịch sử từng ô"));
  fireEvent.click(screen.getByRole("button", { name: /12,8 ₫/ }));
  fireEvent.change(screen.getByLabelText(/Giá \(₫\)/), { target: { value: "7.25" } });
  fireEvent.click(screen.getByText("Thêm vào bản nháp"));
  fireEvent.click(screen.getByRole("button", { name: /14 ₫/ }));
  fireEvent.click(screen.getByText("Dùng mặc định · 7,25 ₫"));
  fireEvent.change(screen.getByLabelText("Lý do"), { target: { value: "Mới" } });
  fireEvent.click(screen.getByText("Xem và lưu"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Giá riêng 14 ₫ → Mặc định 7,25 ₫");
});
test("Excel block, keyboard navigation, X, shared drafts across views and undo/redo", async () => {
  request.mockResolvedValue(matrix);
  open();
  const [base, custom] = await screen.findAllByRole("button", { name: /12,8 ₫/ });
  base.focus();
  fireEvent.keyDown(base, { key: "ArrowRight" });
  expect(custom).toHaveFocus();
  const paste = (value: string) =>
    fireEvent.paste(base, { clipboardData: { getData: () => value } });
  paste("6,0001\t9.00001");
  expect(await screen.findByRole("alert")).toHaveTextContent(/KH1/);
  expect(screen.queryByText(/Xem bản nháp/)).toBeNull();
  paste("6,0001\tX\r\n");
  await screen.findByText(/Xem bản nháp \(2/);
  expect(custom).toHaveAccessibleName(/Không bán/);
  fireEvent.click(screen.getByText("Theo khách hàng"));
  fireEvent.click(screen.getByLabelText("Chỉ hiện giá riêng"));
  expect(request.mock.calls.at(-1)![0]).toContain("only=first");
  expect(await screen.findByRole("button", { name: /KH1.*Không bán/ })).toBeVisible();
  fireEvent.click(screen.getByText("Theo sản phẩm"));
  fireEvent.click(await screen.findByText("Hoàn tác"));
  await screen.findByRole("button", { name: /KH1.*12,8/ });
  fireEvent.click(screen.getByText("Làm lại"));
  const x = await screen.findByRole("button", { name: /KH1.*Không bán/ });
  fireEvent.keyDown(x, { key: "Delete" });
  expect(await screen.findByRole("button", { name: /KH1.*6,0001/ })).toBeVisible();
  expect(request.mock.calls.every(([, opt]) => !opt.body)).toBe(true);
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
test("keyboard editing explains invalid fields and returns focus without submitting on Enter", async () => {
  request.mockResolvedValue(matrix);
  open();
  const user = userEvent.setup();
  const trigger = await screen.findByRole("button", { name: /KH1.*12,8 ₫/ });
  trigger.focus();
  await user.keyboard("{Enter}");
  const input = screen.getByLabelText(/Giá \(₫\)/);
  expect(input).toHaveFocus();
  await user.clear(input);
  await user.keyboard("0");
  expect(input).toHaveAccessibleDescription(/đã dùng giá mặc định/);
  await user.clear(input);
  await user.keyboard("8.00001");
  expect(input).toHaveAccessibleDescription(/tối đa 4/);
  await user.clear(input);
  await user.keyboard("8,45");
  await user.tab();
  const reason = screen.getByLabelText("Lý do");
  expect(reason).toHaveFocus();
  await user.keyboard("   ");
  expect(reason).toHaveAccessibleDescription(/Nhập lý do/);
  await user.keyboard("Ưu đãi{Enter}");
  expect(screen.getByRole("dialog")).toHaveAccessibleName("Xác nhận thay đổi");
  expect(screen.getByText("Lưu")).not.toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Xem bản nháp/)).toBeInTheDocument();
});

test.each([400, 409])("Escape while saving reopens review on delayed %i", async (status) => {
  let reject!: (e: Error) => void;
  request.mockResolvedValueOnce(matrix).mockImplementationOnce(
    () =>
      new Promise((_, r) => {
        reject = r;
      }),
  );
  open();
  fireEvent.click(await screen.findByRole("button", { name: /KH1.*12,8/ }));
  fireEvent.change(screen.getByLabelText("Lý do"), { target: { value: "Giảm giá" } });
  fireEvent.click(screen.getByText("Xem và lưu"));
  fireEvent.click(screen.getByText("Lưu"));
  await userEvent.keyboard("{Escape}");
  await screen.findByText(/Kiểm tra yêu cầu/);
  reject(new AdminHttpError(status, "CONFLICT", "Conflict"));
  await screen.findByRole("alert");
  expect(screen.getByRole("dialog")).toHaveAccessibleName("Xác nhận thay đổi");
  expect(screen.getByLabelText("Lý do")).toHaveValue("Giảm giá");
  if (status === 409) expect(screen.getByText("Lưu")).toBeDisabled();
});

test("narrow matrix with long labels retains draft across routes and removal transfers focus", async () => {
  vi.stubGlobal("innerWidth", 320);
  const name = "An".repeat(100);
  request.mockResolvedValue({ ...matrix, customers: [{ ...matrix.customers[0], name }] });
  const client = new QueryClient();
  const page = open(client);
  expect(await screen.findByText("Sản phẩm")).toBeInTheDocument();
  for (const button of screen.getAllByRole("button", { name: /12,8 ₫/ })) {
    fireEvent.click(button);
    fireEvent.change(screen.getByLabelText("Lý do"), { target: { value: "Giữ lại" } });
    fireEvent.click(screen.getByText("Thêm vào bản nháp"));
  }
  page.unmount();
  open(client);
  fireEvent.click(await screen.findByText(/Xem bản nháp \(2/));
  expect(screen.getByLabelText("Lý do")).toHaveValue("Giữ lại");
  const first = screen.getByRole("button", { name: /Bỏ ô này.*Sổ.*Giá mặc định/ });
  first.focus();
  await userEvent.keyboard("{Enter}");
  const last = screen.getByRole("button", { name: /Bỏ ô này.*Sổ.*KH1/ });
  expect(last).toHaveAccessibleName(new RegExp(name));
  expect(last).toHaveFocus();
  vi.unstubAllGlobals();
});

test("revoked access clears staged prices before returning", async () => {
  const client = new QueryClient();
  request.mockResolvedValue(matrix);
  const page = open(client);
  fireEvent.click(await screen.findByRole("button", { name: /KH1.*12,8/ }));
  fireEvent.click(screen.getByText("Thêm vào bản nháp"));
  await screen.findByText(/Xem bản nháp/);
  page.unmount();
  grants.pop();
  const read = open(client);
  await screen.findByText("Sản phẩm");
  read.unmount();
  grants.push("pricing.update");
  open(client);
  await screen.findByText("Sản phẩm");
  expect(screen.queryByText(/Xem bản nháp/)).toBeNull();
});
test("read-only default history is paginated on demand without a customer", async () => {
  grants.splice(3, 1, "pricing.history");
  request
    .mockResolvedValueOnce(matrix)
    .mockResolvedValueOnce({ history: [], more: true })
    .mockResolvedValueOnce({ history: [], more: false });
  open();
  fireEvent.click(await screen.findByText("Lịch sử từng ô"));
  fireEvent.click(screen.getByRole("button", { name: /Xem lịch sử.*Giá mặc định/ }));
  fireEvent.click(await screen.findByText("Sau"));
  await screen.findByText("Trang 2");
  expect(request.mock.calls[2][0]).toBe("/api/erp/prices/history?itemId=private-id&offset=50");
  expect(request.mock.calls[2][1].retryOnUnauthorized).toBe(false);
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
