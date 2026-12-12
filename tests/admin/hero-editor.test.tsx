import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HeroEditorForm } from "@/features/admin/content/homepage/slide-editor";
import { emptyHeroInput, toLocalDateTime } from "@/features/admin/content/homepage/block-editors";
import { heroSlide } from "./helpers/hero-fixtures";
import { AdminHttpError } from "@/lib/admin-http";
const guard = vi.hoisted(() => ({ status: "idle", proceed: vi.fn(), reset: vi.fn() }));
vi.mock("@/features/admin/shared/forms/unsaved-guard", () => ({ useUnsavedChanges: () => guard }));
vi.mock("@/features/admin/content/components/media-picker", () => ({
  default: ({
    onChange,
    scope,
    serverOnly,
  }: {
    onChange: (v: string[]) => void;
    scope: string;
    serverOnly?: boolean;
  }) => (
    <button type="button" data-server-only={serverOnly} onClick={() => onChange(["/new.webp"])}>
      Chọn {scope}
    </button>
  ),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  guard.status = "idle";
});
const initial = () => ({ ...heroSlide(), createdBy: "actor", updatedBy: "actor" });
const resolve = vi.fn(async (url: string) => ({
  url,
  width: 1600,
  height: 800,
  mime: "image/webp",
}));
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
it("shows server-resolved names for other editors and deleted accounts", async () => {
  render(
    <HeroEditorForm
      initial={{
        ...initial(),
        createdByLabel: "Người tạo khác",
        updatedByLabel: "Tài khoản đã xóa",
      }}
      onSave={vi.fn()}
      resolveImage={resolve}
      writable
    />,
  );
  expect(await screen.findByText("Người tạo khác")).toBeInTheDocument();
  expect(screen.getByText("Tài khoản đã xóa")).toBeInTheDocument();
});
it("design-only staff can add a badge and save it without editing bound copy", async () => {
  const save = vi.fn(async (input) => ({ ...initial(), ...input }));
  render(
    <HeroEditorForm
      initial={initial()}
      onSave={save}
      resolveImage={resolve}
      writable={false}
      publishable={false}
      designable
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Thiết kế" }));
  fireEvent.click(screen.getByRole("button", { name: "Thêm nhãn" }));
  change("Văn bản VI", "Mới");
  fireEvent.click(screen.getByRole("button", { name: "Mobile", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Vị trí br" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Lưu trang chiếu" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Lưu trang chiếu" }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].title).toBe(initial().title);
  expect(save.mock.calls[0][0].design.elements.at(-1)).toMatchObject({
    type: "badge",
    text: "Mới",
    mobile: { place: "br" },
  });
});
it("allows a publisher to edit publication without granting content editing", async () => {
  const save = vi.fn(async () => initial());
  render(
    <HeroEditorForm
      initial={initial()}
      onSave={save}
      resolveImage={resolve}
      writable={false}
      publishable
    />,
  );
  await screen.findByText(/1600 × 800/);
  expect(screen.getByLabelText("Tiêu đề (VI)")).toBeDisabled();
  expect(screen.getByRole("switch")).toBeEnabled();
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({
    title: initial().title,
    active: !initial().active,
  });
});
it("keeps publication read-only while a content editor saves an active slide", async () => {
  const save = vi.fn(async () => initial());
  render(
    <HeroEditorForm
      initial={initial()}
      onSave={save}
      resolveImage={resolve}
      writable
      publishable={false}
    />,
  );
  await screen.findByText(/1600 × 800/);
  expect(screen.getByRole("switch")).toBeDisabled();
  expect(screen.getByLabelText("Bắt đầu xuất bản")).toBeDisabled();
  expect(screen.getByLabelText("Hết hạn")).toBeDisabled();
  change("Tiêu đề (VI)", "Nội dung được sửa");
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({
    active: initial().active,
    publishAt: initial().publishAt,
    expireAt: initial().expireAt,
  });
});
it("groups content and formats metadata without raw identifiers or list-managed position", async () => {
  const row = { ...initial(), createdBy: "10000000-0000-4000-8000-000000000099", updatedBy: null };
  const view = render(
    <HeroEditorForm initial={row} onSave={vi.fn()} resolveImage={resolve} writable />,
  );
  await screen.findByText(/1600 × 800/);
  for (const name of ["Nội dung", "Nút CTA", "SEO ảnh"])
    expect(screen.getByRole("heading", { name, exact: true })).toBeInTheDocument();
  expect(screen.queryByLabelText("Vị trí", { exact: true })).not.toBeInTheDocument();
  expect(view.container.textContent).not.toContain(row.createdBy);
  expect(view.container.textContent).not.toContain(row.createdAt);
  expect(screen.getByRole("tabpanel")).toBeInTheDocument();
  for (const picker of screen.getAllByText("Chọn hero"))
    expect(picker).toHaveAttribute("data-server-only", "true");
});
it("requires VI title and desktop, switches tabs without submit/reset and submits explicit EN clears without actors", async () => {
  const save = vi.fn(async () => initial());
  render(<HeroEditorForm initial={initial()} onSave={save} resolveImage={resolve} writable />);
  await screen.findByText(/1600 × 800/);
  change("Tiêu đề (VI)", "Giữ VI");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "English" }), { button: 0 });
  change("Tiêu đề (EN)", "");
  expect(save).not.toHaveBeenCalled();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Tiếng Việt" }), { button: 0 });
  expect(screen.getByLabelText("Tiêu đề (VI)")).toHaveValue("Giữ VI");
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  const payload = save.mock.calls[0][0];
  expect(payload).toMatchObject({ title: "Giữ VI", titleEn: "", imageDesktop: "/a.webp" });
  expect(payload).not.toHaveProperty("createdBy");
  expect(payload).not.toHaveProperty("id");
});
it("validates empty desktop/title, focal ranges, tracking and CTA pairing without losing edits", async () => {
  const save = vi.fn();
  render(
    <HeroEditorForm initial={emptyHeroInput()} onSave={save} resolveImage={resolve} writable />,
  );
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await screen.findByRole("alert");
  expect(save).not.toHaveBeenCalled();
  change("Tiêu đề (VI)", "Tên mới");
  change("Tiêu điểm X", "101");
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  expect(screen.getByLabelText("Tiêu đề (VI)")).toHaveValue("Tên mới");
  expect(save).not.toHaveBeenCalled();
});
it("converts dates to UTC and saves lifecycle, CTA, order, tracking and optional media", async () => {
  const save = vi.fn(async () => initial());
  render(<HeroEditorForm initial={initial()} onSave={save} resolveImage={resolve} writable />);
  await screen.findByText(/1600 × 800/);
  change("Bắt đầu xuất bản", "2027-01-01T10:30");
  change("Hết hạn", "2027-02-01T10:30");
  change("Mã theo dõi", "campaign.1");
  change("Tiêu điểm X", "20");
  fireEvent.click(screen.getAllByText("Chọn hero")[1]);
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("/new.webp"));
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({
    publishAt: new Date("2027-01-01T10:30").toISOString(),
    expireAt: new Date("2027-02-01T10:30").toISOString(),
    position: initial().position,
    focalX: 20,
    trackingKey: "campaign.1",
    imageTablet: "/new.webp",
    primaryUrl: "/products?q=x#y",
    secondaryUrl: "#more",
  });
  expect(toLocalDateTime(new Date("2027-01-01T10:30").toISOString())).toBe("2027-01-01T10:30");
});
it("stores literal UTC from Vietnamese wall time (dedicated TZ run)", async () => {
  expect(new Date("2027-01-01T00:00:00.000Z").getTimezoneOffset()).toBe(-420);
  const save = vi.fn(async () => initial());
  render(<HeroEditorForm initial={initial()} onSave={save} resolveImage={resolve} writable />);
  await screen.findByText(/1600 × 800/);
  change("Bắt đầu xuất bản", "2027-01-01T10:30");
  change("Hết hạn", "2027-02-01T10:30");
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({
    publishAt: "2027-01-01T03:30:00.000Z",
    expireAt: "2027-02-01T03:30:00.000Z",
  });
});
it.each([
  [1600, 800, true],
  [1920, 900, false],
])("shows resolution guidance for %s×%s without blocking save", async (width, height, warning) => {
  render(
    <HeroEditorForm
      initial={initial()}
      onSave={vi.fn()}
      resolveImage={async (url) => ({ url, width, height, mime: "image/webp" })}
      writable
    />,
  );
  await screen.findByText(new RegExp(`${width} × ${height}`));
  expect(Boolean(screen.queryByText(/Ảnh desktop nhỏ hơn/))).toBe(warning);
  expect(screen.getByText("Lưu trang chiếu")).not.toBeDisabled();
});
it.each([409, 403])("retains edits on %s and blocks after permission loss", async (status) => {
  const save = vi.fn().mockRejectedValue(new AdminHttpError(status, "FAILED", "Không thể lưu"));
  const view = render(
    <HeroEditorForm initial={initial()} onSave={save} resolveImage={resolve} writable />,
  );
  await screen.findByText(/1600 × 800/);
  change("Tiêu đề (VI)", "Chưa lưu");
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Tiêu đề (VI)")).toHaveValue("Chưa lưu");
  view.rerender(
    <HeroEditorForm initial={initial()} onSave={save} resolveImage={resolve} writable={false} />,
  );
  expect(screen.getByText("Lưu trang chiếu")).toBeDisabled();
});
it.each([
  ["Tiêu điểm X", "101"],
  ["Mã theo dõi", "bad key"],
  ["URL nút chính", "//evil.com"],
  ["Hết hạn", "2000-01-01T00:00"],
])("rejects invalid %s on an otherwise complete form", async (label, value) => {
  const save = vi.fn();
  render(
    <HeroEditorForm
      initial={{ ...initial(), publishAt: "2027-01-01T00:00:12.123Z" }}
      onSave={save}
      resolveImage={resolve}
      writable
    />,
  );
  await screen.findByText(/1600 × 800/);
  change(label, value);
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await screen.findByRole("alert");
  expect(save).not.toHaveBeenCalled();
});
it("preserves untouched timestamp precision and removes optional media without changing desktop", async () => {
  const row = { ...initial(), publishAt: "2027-01-01T00:00:12.123Z", imageTablet: "/tablet.webp" },
    save = vi.fn(async () => row);
  render(<HeroEditorForm initial={row} onSave={save} resolveImage={resolve} writable />);
  await waitFor(() => expect(screen.getAllByText(/1600 × 800/)).toHaveLength(2));
  fireEvent.click(screen.getByText("Bỏ ảnh tablet"));
  await waitFor(() => expect(screen.getAllByText(/1600 × 800/)).toHaveLength(1));
  fireEvent.click(screen.getByText("Lưu trang chiếu"));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({
    imageDesktop: "/a.webp",
    imageTablet: null,
    publishAt: row.publishAt,
  });
});
it("does not save unresolved images, preserves values on image errors, and confirms dirty navigation", async () => {
  guard.status = "blocked";
  const save = vi.fn(),
    failed = vi.fn().mockRejectedValue(new Error("Không đọc được ảnh"));
  render(<HeroEditorForm initial={initial()} onSave={save} resolveImage={failed} writable />);
  await screen.findByText("Không đọc được ảnh");
  change("Tiêu đề (VI)", "Còn nguyên");
  expect(screen.getByText("Lưu trang chiếu")).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText("Rời trang khi chưa lưu?")).toBeInTheDocument();
});
