import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { HeroSettingsForm } from "@/features/admin/content/homepage/layout-settings";
import { heroBlock } from "./helpers/hero-fixtures";
import { AdminHttpError } from "@/lib/admin-http";
vi.mock("@/features/admin/content/homepage/preview-frame", () => ({
  HeroPreviewFrame: () => <p>Xem trước khung thật</p>,
}));
afterEach(cleanup);
it("rejects an out-of-bounds interval without submitting or losing edits", () => {
  const save = vi.fn();
  render(<HeroSettingsForm block={heroBlock()} slides={[]} writable onSave={save} />);
  fireEvent.change(screen.getByLabelText("Khoảng chuyển (ms)"), { target: { value: "100" } });
  fireEvent.click(screen.getByText("Lưu giao diện"));
  expect(screen.getByRole("alert")).toHaveTextContent("2000");
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Khoảng chuyển (ms)")).toHaveValue(100);
});
it("shows five neutral SVG cards; Preview never saves and Apply saves revision-checked settings", async () => {
  const save = vi.fn(async (input) => ({ ...heroBlock(), ...input, revision: 8 }));
  const { container } = render(
    <HeroSettingsForm
      block={{ ...heroBlock(), revision: 7 }}
      slides={heroBlock().slides}
      writable
      onSave={save}
    />,
  );
  expect(container.querySelectorAll("svg[data-hero-thumbnail]")).toHaveLength(5);
  expect(screen.getByText("Đang dùng")).toBeInTheDocument();
  const card = screen.getByRole("region", { name: "Toàn chiều rộng" });
  fireEvent.click(within(card).getByText("Xem trước"));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText("Xem trước khung thật")).toBeInTheDocument();
  fireEvent.click(within(card).getByText("Áp dụng"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0]).toEqual([
    expect.objectContaining({ settings: expect.objectContaining({ layout: "fullwidth" }) }),
    7,
  ]);
});
it("saves disabled state and appearance enums/custom interval, retaining edits on conflict", async () => {
  const save = vi.fn().mockRejectedValue(new AdminHttpError(409, "CONFLICT", "Stale"));
  render(<HeroSettingsForm block={heroBlock()} slides={[]} writable onSave={save} />);
  fireEvent.click(screen.getByLabelText("Bật Hero Slider"));
  fireEvent.change(screen.getByLabelText("Khoảng chuyển (ms)"), { target: { value: "7250" } });
  fireEvent.change(screen.getByLabelText("Hiệu ứng"), { target: { value: "zoom" } });
  fireEvent.change(screen.getByLabelText("Căn ngang"), { target: { value: "right" } });
  fireEvent.change(screen.getByLabelText("Căn dọc"), { target: { value: "bottom" } });
  fireEvent.click(screen.getByText("Lưu giao diện"));
  await screen.findByRole("alert");
  expect(save.mock.calls[0][0]).toMatchObject({
    enabled: false,
    settings: { delayMs: 7250, effect: "zoom", alignH: "right", alignV: "bottom" },
  });
  expect(screen.getByLabelText("Khoảng chuyển (ms)")).toHaveValue(7250);
  expect(screen.getByText("Lưu giao diện")).toBeDisabled();
});
it("enforces read-only permission and interval bounds", () => {
  render(<HeroSettingsForm block={heroBlock()} slides={[]} writable={false} onSave={vi.fn()} />);
  expect(screen.getByText("Lưu giao diện")).toBeDisabled();
  expect(screen.getByLabelText("Khoảng chuyển (ms)")).toBeDisabled();
});
