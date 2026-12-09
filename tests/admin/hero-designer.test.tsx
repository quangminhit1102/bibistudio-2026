import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  expect(screen.getByLabelText("Màu lớp phủ — chọn màu")).toHaveValue("#aabbcc");
  expect(screen.getByLabelText("Màu lớp phủ")).toHaveValue("#abc");
});
it("labels tokens in Vietnamese and displays live slider values", () => {
  render(<Harness />);
  expect(
    within(screen.getByLabelText("Chiều rộng nội dung")).getByRole("option", { name: "Vừa" }),
  ).toHaveValue("md");
  expect(
    within(screen.getByLabelText("Khoảng đệm")).getByRole("option", { name: "Nhỏ" }),
  ).toHaveValue("sm");
  expect(
    within(screen.getByLabelText("Cỡ chữ")).getByRole("option", { name: "Rất nhỏ" }),
  ).toHaveValue("xs");
  fireEvent.change(screen.getByRole("slider", { name: "Độ đậm lớp phủ", exact: true }), {
    target: { value: "0.45" },
  });
  expect(screen.getByText("45%")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("slider", { name: "Độ đậm", exact: true }), {
    target: { value: "600" },
  });
  expect(screen.getByText("600")).toBeInTheDocument();
});
it("rejects invalid hex drafts without changing the design and synchronizes the swatch", () => {
  render(<Harness />);
  const input = screen.getByLabelText("Màu lớp phủ");
  fireEvent.change(input, { target: { value: "url(x)" } });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("alert")).toHaveTextContent("Mã màu");
  expect(model()).toBeNull();
  fireEvent.change(input, { target: { value: "#abc" } });
  expect(model()?.overlay.color).toBe("#abc");
  expect(screen.getByLabelText("Màu lớp phủ — chọn màu")).toHaveValue("#aabbcc");
  fireEvent.change(screen.getByLabelText("Màu lớp phủ — chọn màu"), {
    target: { value: "#123456" },
  });
  expect(input).toHaveValue("#123456");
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
  fireEvent.click(screen.getByRole("button", { name: "Ẩn phần tử 1", exact: true }));
  expect(screen.getByRole("button", { name: "Hiện phần tử 1", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(screen.getByText("Đã ẩn")).toBeInTheDocument();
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
  fireEvent.click(screen.getByRole("button", { name: "Ẩn phần tử 1", exact: true }));
  expect(model()?.elements[0]).toMatchObject({ visible: true, mobile: { visible: false } });
});
