import { TrashPage } from "../../src/features/admin/erp/Deletion";
import userEvent from "@testing-library/user-event";
import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Items } from "../../src/features/admin/erp/pages";
import { AdminHttpError } from "../../src/lib/admin-http";

const request = vi.fn();
let fullAccess = false;
const grants = ["sales_items.view"];
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: grants, fullAccess } },
    http: { request },
  }),
}));
afterEach(() => {
  fullAccess = false;
  cleanup();
  sessionStorage.clear();
  request.mockReset();
  grants.splice(1);
});
const item = {
  id: "private",
  code: "ABC",
  name: "Sổ",
  barcode: "00123",
  unit: "Cái",
  defaultPrice: "0.1234",
  state: "active",
  revision: "2",
};
function open(client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <Items />
    </QueryClientProvider>,
  );
}
test("SKU table uses server pagination, resets filters and gates actions", async () => {
  request.mockResolvedValue({ items: [item], total: 45 });
  open();
  expect(await screen.findByText("00123")).toBeVisible();
  expect(screen.queryByText("Thêm mới")).toBeNull();
  expect(screen.queryByText("Xuất CSV")).toBeNull();
  expect(screen.queryByText("Sửa")).toBeNull();
  fireEvent.click(screen.getByLabelText("Trang cuối"));
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("page=3"));
  expect(screen.queryByRole("option", { name: "Đã xóa" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Trạng thái"), { target: { value: "inactive" } });
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("status=inactive"));
  expect(request.mock.lastCall?.[0]).toContain("page=1");
});
test("lost SKU response retains exactly the submitted barcode, price and key across remount", async () => {
  grants.push("sales_items.create");
  request
    .mockResolvedValueOnce({ items: [], total: 0 })
    .mockRejectedValueOnce(new Error("lost"))
    .mockImplementation(async (_, options) =>
      options.method === "POST" ? { id: item.id, revision: 1 } : { items: [item], total: 1 },
    );
  const client = new QueryClient();
  const view = open(client);
  const add = await screen.findByRole("button", { name: "Thêm mới" });
  expect(add.querySelector("svg")).toBeTruthy();
  fireEvent.click(add);
  for (const [label, value] of [
    ["Tên sản phẩm", "Sổ"],
    ["Đơn vị", "Cái"],
    ["Mã vạch", "00123"],
    ["Giá mặc định", "0.1234"],
  ])
    fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
  fireEvent.click(screen.getByText("Lưu"));
  await screen.findByText("Kiểm tra lại");
  const call = request.mock.calls[1];
  expect(call[1].body).not.toHaveProperty("code");
  expect(call[1].body).toMatchObject({
    key: expect.any(String),
    action: "create",
    barcode: "00123",
    defaultPrice: "0.1234",
  });
  view.unmount();
  open(client);
  fireEvent.click(await screen.findByText("Kiểm tra lại"));
  await screen.findByText("Đã lưu sản phẩm.");
  await waitFor(() =>
    expect(request.mock.calls.filter(([, options]) => options.method === "POST")).toEqual([
      call,
      call,
    ]),
  );
});
test("a missing unit does not block code-only edits", async () => {
  grants.push("sales_items.update");
  request.mockResolvedValue({ items: [{ ...item, unit: null }], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sửa" }));
  expect(screen.getByLabelText("Đơn vị")).not.toBeRequired();
  expect(screen.getByLabelText("Mã SKU")).toHaveProperty("readOnly", true);
  fireEvent.click(screen.getByText("Lưu"));
  await waitFor(() => expect(request.mock.calls[1][1].body).toMatchObject({ unit: null }));
});
test("edit keeps dirty values on Escape and returns focus on explicit discard", async () => {
  grants.push("sales_items.update");
  request.mockResolvedValue({ items: [item], total: 1 });
  open();
  const edit = await screen.findByRole("button", { name: /^Thao tác / });
  edit.focus();
  await userEvent.click(edit);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sửa" }));
  expect(screen.queryByRole("textbox", { name: "Giá mặc định" })).toBeNull();
  const name = screen.getByRole("textbox", { name: "Tên sản phẩm" });
  fireEvent.change(name, { target: { value: "Mới" } });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(await screen.findByText("Tiếp tục sửa")).toBeVisible();
  expect(name).toHaveValue("Mới");
  fireEvent.click(screen.getByText("Bỏ thay đổi"));
  await waitFor(() => expect(edit).toHaveFocus());
});
test("delete requires confirmation and displays a server link blocker", async () => {
  grants.push("sales_items.delete");
  request
    .mockResolvedValueOnce({ items: [item], total: 1 })
    .mockRejectedValueOnce(new AdminHttpError(409, "ITEM_LINKED", "Còn tồn kho."));
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  expect(screen.queryByRole("menuitem", { name: "Xóa vĩnh viễn" })).toBeNull();
  await userEvent.click(await screen.findByRole("menuitem", { name: "Xóa" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Còn tồn kho.");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].body).toMatchObject({
    mode: "trash",
    rows: [{ kind: "items", id: "private", revision: 2 }],
  });
});

test("items opens its scoped Excel importer", async () => {
  grants.push("sales_items.create", "sales_items.import");
  request.mockResolvedValue({ items: [], rows: [], total: 0 });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Import Excel" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent("Chỉ tạo mới");
});
test("reload reconciles actor's items marker without replaying a write", async () => {
  const key = crypto.randomUUID();
  sessionStorage.setItem("erp-items:staff", key);
  request.mockImplementation(async (url, opts) =>
    url.endsWith("/reconcile") ? { saved: true } : { items: [], total: 0 },
  );
  open();
  fireEvent.click(await screen.findByText("Tra cứu lần lưu"));
  await waitFor(() => expect(sessionStorage.getItem("erp-items:staff")).toBeNull());
  expect(request).toHaveBeenCalledWith(
    "/api/erp/items/reconcile",
    expect.objectContaining({ body: { key } }),
  );
});
test("editing a default price submits its own revision", async () => {
  grants.push("sales_items.update", "pricing.update", "pricing.view", "customers.view");
  request.mockResolvedValue({ items: [{ ...item, defaultRevision: "1" }], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Sửa" }));
  fireEvent.change(screen.getByLabelText("Giá mặc định"), { target: { value: "1234" } });
  fireEvent.click(screen.getByText("Lưu"));
  await waitFor(() =>
    expect(request.mock.calls[1][1].body.priceChange).toEqual({
      defaultRevision: 1,
      price: "1234",
    }),
  );
});

test("catalogs keep only soft delete even for admin", async () => {
  fullAccess = true;
  grants.push("sales_items.delete");
  request.mockResolvedValue({ items: [item], total: 1 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  expect(screen.getByRole("menuitem", { name: "Xóa" })).toBeVisible();
  expect(screen.queryByText("Xóa vĩnh viễn")).toBeNull();
  expect(screen.queryByText("Thùng rác")).toBeNull();
});
test("linked drafts need separate consent and no undo of void", async () => {
  fullAccess = true;
  grants.push("sales_items.delete");
  request
    .mockResolvedValueOnce({ items: [item], total: 1 })
    .mockResolvedValueOnce({
      token: "proof",
      details: [{ ...item, kind: "items", block: "" }],
      drafts: [{ id: "d", code: "PGH-001", revision: 1 }],
    })
    .mockResolvedValueOnce({ saved: true })
    .mockResolvedValue({ items: [], total: 0 });
  open();
  await userEvent.click(await screen.findByRole("button", { name: /^Thao tác / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Xóa" }));
  expect(await screen.findByText("PGH-001")).toBeVisible();
  const button = screen.getByRole("button", { name: "Xóa" });
  expect(button).toBeDisabled();
  await userEvent.click(screen.getByRole("checkbox", { name: /Đồng ý hủy/ }));
  await userEvent.click(button);
  expect(request.mock.calls[2][1].body).toMatchObject({
    mode: "trash",
    cancelDrafts: true,
    token: "proof",
  });
  expect(screen.queryByText("Hoàn tác")).toBeNull();
});
test("admin trash restores selected records only", async () => {
  fullAccess = true;
  const a = { ...item, kind: "items", revision: 2, deleted: "Hôm nay" };
  request
    .mockResolvedValueOnce({ rows: [a, { ...a, name: "Khác", id: "b" }], more: false })
    .mockResolvedValueOnce({ token: "proof", details: [a] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrashPage />
    </QueryClientProvider>,
  );

  await userEvent.click(await screen.findByRole("checkbox", { name: /Sổ/ }));
  await userEvent.click(screen.getByRole("button", { name: "Khôi phục (1)" }));
  expect(request.mock.lastCall[1].body).toEqual({
    mode: "restore",
    rows: [{ kind: "items", revision: 2, id: "private" }],
  });
  expect(await screen.findByText(/Khôi phục ở trạng thái/)).toBeVisible();
});
test("admin selects an import batch, previews a soft delete and undoes both records", async () => {
  fullAccess = true;
  const rows = [
    { ...item, kind: "items", revision: 2 },
    { ...item, kind: "items", name: "Bút", id: "b", revision: 1 },
  ];
  const batches = [{ id: "batch-1", action: "sheet.items", stamp: "10:15", total: 2 }];
  request.mockImplementation(async (url, opt) => {
    if (url.includes("/records/trash")) return { rows, batches, more: false };
    if (url.includes("/records/change"))
      return opt.body.token || opt.body.mode === "undo"
        ? { saved: true }
        : { token: "proof", details: rows };
    return { items: [], total: 0 };
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrashPage />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Xóa hàng loạt" }));
  await userEvent.selectOptions(await screen.findByLabelText("Lần nhập Excel"), "batch-1");
  await userEvent.click(screen.getByRole("button", { name: "Tìm" }));
  expect(request.mock.lastCall[1].body).toMatchObject({ batch: "batch-1", live: true });
  await userEvent.click(await screen.findByRole("button", { name: "Chọn trang này" }));
  expect(screen.queryByRole("button", { name: "Xóa vĩnh viễn" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Xóa (2)" }));
  await userEvent.click(await screen.findByRole("button", { name: "Xóa" }));
  await userEvent.click(await screen.findByRole("button", { name: "Hoàn tác" }));
  expect(
    request.mock.calls.find(([, options]) => options?.body?.mode === "undo")[1].body.rows,
  ).toEqual([
    { kind: "items", id: "private", revision: 3 },
    { kind: "items", id: "b", revision: 2 },
  ]);
});
test("Admin reviews documents without reposting or exposing a purge command", async () => {
  fullAccess = true;
  request.mockImplementation(async (_url, options) =>
    options.body.documents
      ? { documents: [{ id: "a", code: "PGH-123", state: "void", revision: 2 }], more: false }
      : { rows: [], more: false },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrashPage />
    </QueryClientProvider>,
  );
  for (const [label, path] of [
    ["Phiếu bán", "sales-orders"],
    ["Nhập kho", "receipts"],
  ]) {
    await userEvent.click(screen.getByRole("button", { name: label }));
    expect(await screen.findByRole("link", { name: "PGH-123" })).toHaveAttribute(
      "href",
      "/admin/erp/" + path + "?record=a",
    );
    expect(screen.getByText("Đã hủy")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Xóa vĩnh viễn" })).toBeNull();
  }
  expect(request.mock.calls.every(([url]) => url === "/api/erp/records/trash")).toBe(true);
  expect(request.mock.calls.length).toBe(3);
});
