import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Prices } from "../../src/features/admin/erp/pages";
import { AdminHttpError } from "../../src/lib/admin-http";
const request = vi.fn();
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", userId: "staff", principal: { permissions: ["pricing.update"] } },
    http: { request },
  }),
}));
afterEach(cleanup);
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
  fireEvent.click(await screen.findByRole("button", { name: "456 ₫" }));
  fireEvent.click(screen.getByText(/Dùng mặc định/));
  fireEvent.change(screen.getByLabelText("Lý do"), { target: { value: "Hết ưu đãi" } });
  fireEvent.click(screen.getByText("Xem và lưu"));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Lưu"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Dữ liệu đã thay đổi");
  expect(screen.getByText("Lưu")).toBeDisabled();
  expect(request).toHaveBeenLastCalledWith("/api/erp/prices", {
    method: "POST",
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
