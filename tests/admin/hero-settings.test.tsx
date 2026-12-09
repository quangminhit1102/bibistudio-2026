import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within, act } from "@testing-library/react";
import {
  HeroSettingsForm,
  HeroLayoutSettings,
} from "@/features/admin/content/homepage/layout-settings";
import { heroBlock, heroSlide } from "./helpers/hero-fixtures";
import { AdminHttpError } from "@/lib/admin-http";
import { site } from "@/platform/site";
import { heroDefaults } from "@/components/hero/hero-content";
vi.mock("@/features/admin/content/homepage/preview-frame", () => ({
  HeroPreviewFrame: ({ draft }: { draft: { block: { settings: { delayMs: number } } } }) => (
    <p data-delay={draft.block.settings.delayMs}>Xem trước khung thật</p>
  ),
}));
const runtime = vi.hoisted(() => ({ http: null as unknown }));
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({
    http: runtime.http,
    session: {
      kind: "http",
      userId: "u",
      principal: { permissions: ["hero.view", "hero.design", "hero.publish"], fullAccess: false },
    },
  }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("allows designers to save settings but not publication without publish", () => {
  render(
    <HeroSettingsForm
      block={heroBlock()}
      slides={[]}
      writable
      publishable={false}
      onSave={vi.fn()}
    />,
  );
  expect(screen.getByRole("switch", { name: "Bật Hero Slider" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Lưu giao diện" })).toBeEnabled();
  expect(screen.getByLabelText("Hiệu ứng")).toBeEnabled();
});
it("preserves arrows and dots independently through the existing appearance form", async () => {
  const onSave = vi.fn(async () => heroBlock());
  render(
    <HeroSettingsForm
      block={{ ...heroBlock(), settings: { ...heroDefaults, layout: "classic" } }}
      slides={heroBlock().slides}
      writable
      onSave={onSave}
    />,
  );
  expect(screen.getByRole("switch", { name: "Hiện mũi tên" })).toBeChecked();
  fireEvent.click(screen.getByRole("switch", { name: "Hiện mũi tên" }));
  expect(screen.getByRole("switch", { name: "Hiện dấu chấm" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Lưu giao diện" }));
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  expect(onSave.mock.calls[0][0].settings).toMatchObject({
    arrows: false,
    dots: true,
    layout: "classic",
  });
});
it("offers English preview only if the active site configures English", () => {
  render(
    <HeroSettingsForm block={heroBlock()} slides={heroBlock().slides} writable onSave={vi.fn()} />,
  );
  fireEvent.click(screen.getAllByText("Xem trước")[0]);
  expect(screen.queryAllByRole("option", { name: "English" })).toHaveLength(
    site.locales.includes("en") ? 1 : 0,
  );
});
it("keeps settings saveable through a broken and a pending image, fetching one id-filtered metadata map", async () => {
  const waiting: { onerror: (() => void) | null }[] = [];
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 1920;
      naturalHeight = 900;
      set src(value: string) {
        if (value.includes("slow")) waiting.push(this);
        else queueMicrotask(() => this.onerror?.());
      }
    },
  );
  const id = "10000000-0000-4000-8000-000000000099";
  const request = vi.fn(async (path: string, options?: { method?: string; body?: unknown }) => {
    if (path.startsWith("/api/homepage"))
      return {
        ...heroBlock(),
        ...(options?.body as object),
        revision: options?.method === "PUT" ? 8 : 7,
      };
    if (path.startsWith("/api/hero-slides"))
      return {
        items: [
          heroSlide({ imageDesktop: id }),
          heroSlide({ id: crypto.randomUUID(), imageDesktop: "/bad.webp" }),
          heroSlide({ id: crypto.randomUUID(), imageDesktop: "/slow.webp" }),
        ],
      };
    return { items: [{ id, width: 1920, height: 900, mime: "image/webp" }] };
  });
  runtime.http = { request };
  render(<HeroLayoutSettings />);
  await screen.findByText("Lưu giao diện");
  fireEvent.click(screen.getByText("Lưu giao diện"));
  await waitFor(() =>
    expect(request.mock.calls.some(([, options]) => options?.method === "PUT")).toBe(true),
  );
  await act(async () => {
    for (const image of waiting) image.onerror?.();
  });
  await screen.findByText(/2 trang chiếu/);
  const media = request.mock.calls.filter(([path]) => path.startsWith("/api/media"));
  expect(media).toHaveLength(1);
  expect(media[0][0]).toContain("ids=" + id);
  expect(screen.getByText("Lưu giao diện")).not.toBeDisabled();
});
it("rejects an out-of-bounds interval without submitting or losing edits", () => {
  const save = vi.fn();
  render(<HeroSettingsForm block={heroBlock()} slides={[]} writable onSave={save} />);
  fireEvent.change(screen.getByLabelText("Khoảng chuyển (ms)"), { target: { value: "100" } });
  fireEvent.click(screen.getByText("Lưu giao diện"));
  expect(screen.getByRole("alert")).toHaveTextContent("2000");
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Khoảng chuyển (ms)")).toHaveValue(100);
});
it("shows seven neutral SVG cards; Preview never saves and Apply saves revision-checked settings", async () => {
  const save = vi.fn(async (input) => ({ ...heroBlock(), ...input, revision: 8 }));
  const { container } = render(
    <HeroSettingsForm
      block={{ ...heroBlock(), revision: 7 }}
      slides={heroBlock().slides}
      writable
      onSave={save}
    />,
  );
  expect(container.querySelectorAll("svg[data-hero-thumbnail]")).toHaveLength(7);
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
  expect(screen.getByRole("switch", { name: "Bật Hero Slider" })).toBeChecked();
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
it("enables Classic alignment and effect controls", () => {
  const block = heroBlock();
  render(
    <HeroSettingsForm
      block={{ ...block, settings: { ...block.settings, layout: "classic" } }}
      slides={[]}
      writable
      onSave={vi.fn()}
    />,
  );
  for (const label of ["Hiệu ứng", "Căn ngang", "Căn dọc"])
    expect(screen.getByLabelText(label)).toBeEnabled();
  expect(screen.queryByText(/Classic dùng kiểu dáng nguyên bản/)).not.toBeInTheDocument();
  expect(screen.getByLabelText("Khoảng chuyển (ms)")).not.toBeDisabled();
});
it("preserves an explicit interval in both Classic preview and Apply", async () => {
  const block = heroBlock();
  const save = vi.fn(async (input) => ({ ...block, ...input, revision: 8 }));
  render(
    <HeroSettingsForm
      block={{ ...block, settings: { ...block.settings, delayMs: 7250 } }}
      slides={[]}
      writable
      onSave={save}
    />,
  );
  const classic = within(screen.getByRole("region", { name: "Classic" }));
  fireEvent.click(classic.getByText("Xem trước"));
  expect(screen.getByText("Xem trước khung thật")).toHaveAttribute("data-delay", "7250");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(classic.getByText("Áp dụng"));
  await screen.findByRole("status");
  expect(save.mock.calls[0][0].settings).toMatchObject({ layout: "classic", delayMs: 7250 });
});
