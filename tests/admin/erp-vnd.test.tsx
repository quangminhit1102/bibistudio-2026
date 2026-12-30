import { afterEach, expect, test } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VndInput } from "@/features/admin/shared/forms/VndInput";
import { printAmounts, type PrintDraft } from "@/features/admin/sales/print-draft";
afterEach(cleanup);
test("Vietnamese currency preserves fractional digits and exact form data", async () => {
  const user = userEvent.setup();
  render(
    <form>
      <VndInput name="price" />
    </form>,
  );
  const field = screen.getByRole("textbox") as HTMLInputElement;
  await user.type(field, "1250000,1250");
  expect(field).toHaveValue("1.250.000,1250");
  expect(new FormData(field.form!).get("price")).toBe("1250000.1250");
  field.select();
  await user.paste("0.1234");
  expect(field).toHaveValue("0,1234");
  field.select();
  await user.paste("12.345.678 ₫");
  expect(new FormData(field.form!).get("price")).toBe("12345678");
});
test("ERP print-only changes keep decimal quantities, prices and VAT exact", () => {
  const paper = {
    company: "C",
    customer: "A",
    title: "Phiếu",
    date: "2026-12-30",
    vat: true,
    vatRate: "8",
    items: [{ quantity: "1.25", price: "15000.125", unit: "kg", name: "A" }],
  } as PrintDraft;
  expect(printAmounts(paper)).toMatchObject({
    subtotal: "18750.15625000",
    total: "20250.168750000000",
  });
});
