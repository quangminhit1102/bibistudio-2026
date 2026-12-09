import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HeroDesigner } from "@/features/admin/content/homepage/designer/hero-designer";
import { defaultHeroDesign, type HeroDesign } from "../../backend/src/homepage/design";
afterEach(cleanup);
function Harness({ initial = null }: { initial?: HeroDesign | null }) {
  const [design, setDesign] = useState(initial);
  return (
    <>
      <HeroDesigner value={design} onChange={setDesign} disabled={false} />
      <output data-testid="model">{JSON.stringify(design)}</output>
    </>
  );
}
const model = (): HeroDesign | null => JSON.parse(screen.getByTestId("model").textContent!);
it("displays short hex colors correctly in native color controls", () => {
  render(
    <Harness initial={{ ...defaultHeroDesign(), overlay: { color: "#abc", opacity: 0.4 } }} />,
  );
  expect(screen.getByLabelText("Màu lớp phủ")).toHaveValue("#aabbcc");
});
it("reorders and removes bound elements, toggles visibility and resets without copying bound text", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Xuống 1", exact: true }));
  expect(
    model()
      ?.elements.slice(0, 2)
      .map((e) => e.type),
  ).toEqual(["title", "subtitle"]);
  expect(model()?.elements[0]).not.toHaveProperty("text");
  fireEvent.click(screen.getByRole("button", { name: "Ẩn hiện 1", exact: true }));
  expect(model()?.elements[0].visible).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Xóa phần tử 1", exact: true }));
  expect(model()?.elements.some((e) => e.type === "title")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Khôi phục mặc định" }));
  expect(model()).toBeNull();
  expect(screen.getByRole("button", { name: "Tiêu đề 2", exact: true })).toBeInTheDocument();
});
it("supports an empty design and enforces the 12 element bound", () => {
  render(<Harness initial={{ ...defaultHeroDesign(), elements: [] }} />);
  expect(screen.getByText(/Chưa có phần tử/)).toBeInTheDocument();
  for (let i = 0; i < 12; i++)
    fireEvent.click(screen.getByRole("button", { name: "Thêm văn bản", exact: true }));
  expect(model()?.elements).toHaveLength(12);
  expect(screen.getByRole("button", { name: "Thêm văn bản", exact: true })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Thêm nhãn", exact: true })).toBeDisabled();
});
it("edits and clears mobile overrides without changing desktop properties", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Mobile", exact: true }));
  fireEvent.change(screen.getByLabelText("Cỡ chữ"), { target: { value: "xs" } });
  fireEvent.change(screen.getByLabelText("Căn chữ"), { target: { value: "right" } });
  fireEvent.click(screen.getByLabelText("Hiện trên Mobile"));
  expect(model()?.elements[0]).toMatchObject({
    style: { size: "base", align: "left" },
    mobile: { size: "xs", align: "right", visible: false },
  });
  fireEvent.click(screen.getByRole("button", { name: "Dùng thiết lập Desktop" }));
  expect(model()?.elements[0]).not.toHaveProperty("mobile");
});
it("list visibility obeys Mobile mode without hiding the desktop element", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Mobile", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Ẩn hiện 1", exact: true }));
  expect(model()?.elements[0]).toMatchObject({ visible: true, mobile: { visible: false } });
});
