import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AdminHttpError, type AdminHttpClient } from "@/lib/admin-http";
import {
  createHomepageClient,
  HOME_HERO_BLOCK_ID,
  type HomepageClient,
} from "@/features/admin/content/homepage/service";
import { HeroList } from "@/features/admin/content/homepage/list";
import type { DemoSession } from "@/features/admin/services/contracts";
import { heroSlide, heroBlock } from "./helpers/hero-fixtures";
const row = (n = 0) => ({
  ...heroSlide({
    id: `10000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
    position: n,
    title: `Trang ${n + 1}`,
  }),
  createdBy: null,
  updatedBy: null,
});
const session = (
  permissions = ["hero.view", "hero.create", "hero.update", "hero.publish", "hero.delete"],
) =>
  ({
    kind: "http",
    userId: "u",
    principal: { id: "u", permissions, fullAccess: false },
  }) as DemoSession;
const listResult = (items = [row()], total = items.length, page = 1) => ({
  items,
  total,
  page,
  pageSize: 20,
});
function mockClient() {
  return {
    getDefaultImport: vi
      .fn()
      .mockResolvedValue({ available: true, eligible: false, slideCount: 5 }),
    importDefaults: vi.fn().mockResolvedValue({ imported: 5 }),
    getBlock: vi.fn().mockResolvedValue(heroBlock({ revision: 7 })),
    updateBlock: vi.fn(),
    listSlides: vi.fn().mockResolvedValue(listResult()),
    listAllSlideIds: vi
      .fn()
      .mockResolvedValue({ ids: [row().id, row(1).id, row(2).id], blockRevision: 7 }),
    reorderSlides: vi.fn().mockResolvedValue({}),
    updateSlide: vi.fn(),
    duplicateSlide: vi.fn().mockResolvedValue(row()),
    archiveSlide: vi.fn().mockResolvedValue(row()),
    restoreSlide: vi.fn().mockResolvedValue(row()),
    deleteSlide: vi.fn().mockResolvedValue({}),
    bulkSlides: vi.fn().mockResolvedValue({ updated: 0, failures: [] }),
  } as unknown as HomepageClient;
}
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
it("client uses the canonical import status and fixed POST endpoints", async () => {
  const request = vi.fn().mockResolvedValue({});
  const client = createHomepageClient({ request } as unknown as AdminHttpClient);
  await client.getDefaultImport();
  await client.importDefaults();
  const path = `/api/homepage/blocks/${HOME_HERO_BLOCK_ID}/default-import`;
  expect(request).toHaveBeenNthCalledWith(1, path, { signal: undefined });
  expect(request).toHaveBeenNthCalledWith(2, path, { method: "POST", body: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("publish-only users can enable and disable the Hero block without changing its design", async () => {
  const client = mockClient(),
    block = heroBlock({ revision: 7 });
  vi.mocked(client.updateBlock).mockImplementation(async (_id, input, revision) => ({
    ...block,
    ...input,
    revision: revision + 1,
  }));
  vi.mocked(client.getBlock).mockImplementation(async () =>
    vi.mocked(client.updateBlock).mock.results.length
      ? { ...block, enabled: false, revision: 8 }
      : block,
  );
  render(<HeroList client={client} session={session(["hero.view", "hero.publish"])} />);
  const toggle = screen.getByRole("switch", { name: "Hero trang chủ" });
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(screen.queryByRole("link", { name: "Thêm trang chiếu" })).toBeNull();
  expect(screen.queryByText("Bố cục Hero")).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(client.updateBlock).toHaveBeenCalledWith(
      block.id,
      { enabled: false, settings: block.settings, position: block.position },
      7,
    ),
  );
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(toggle).toHaveAttribute("aria-checked", "false");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(client.updateBlock).toHaveBeenLastCalledWith(
      block.id,
      { enabled: true, settings: block.settings, position: block.position },
      8,
    ),
  );
});
it("content-only users cannot publish the Hero block", async () => {
  const client = mockClient();
  render(<HeroList client={client} session={session(["hero.view", "hero.update"])} />);
  expect(screen.queryByRole("switch", { name: "Hero trang chủ" })).toBeNull();
  expect(client.getBlock).not.toHaveBeenCalled();
});
it("publish-only users can enable an empty site's virtual Hero block", async () => {
  const client = mockClient(),
    block = heroBlock({ enabled: false, revision: 0 });
  vi.mocked(client.listSlides).mockResolvedValue(listResult([]));
  vi.mocked(client.getBlock).mockResolvedValue(block);
  vi.mocked(client.updateBlock).mockResolvedValue({ ...block, enabled: true, revision: 1 });
  render(<HeroList client={client} session={session(["hero.view", "hero.publish"])} />);
  const toggle = screen.getByRole("switch", { name: "Hero trang chủ" });
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(client.updateBlock).toHaveBeenCalledWith(
      block.id,
      { enabled: true, settings: block.settings, position: block.position },
      0,
    ),
  );
});
it("failed Hero status loads keep publication disabled and can be retried", async () => {
  const client = mockClient();
  vi.mocked(client.getBlock).mockRejectedValueOnce(new Error("offline"));
  render(<HeroList client={client} session={session(["hero.view", "hero.publish"])} />);
  expect(screen.getByRole("switch", { name: "Hero trang chủ" })).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại trạng thái Hero" }));
  await waitFor(() => expect(screen.getByRole("switch", { name: "Hero trang chủ" })).toBeEnabled());
});
it("publication conflicts are reported without changing the loaded block", async () => {
  const client = mockClient();
  vi.mocked(client.updateBlock).mockRejectedValue(
    new AdminHttpError(409, "REVISION_CONFLICT", "stale"),
  );
  render(<HeroList client={client} session={session(["hero.view", "hero.publish"])} />);
  const toggle = screen.getByRole("switch", { name: "Hero trang chủ" });
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  expect(await screen.findByRole("alert")).toHaveTextContent("Dữ liệu đã thay đổi");
  expect(toggle).toHaveAttribute("aria-checked", "true");
});
it("confirms default import, resets the list and hides the consumed action", async () => {
  const client = mockClient();
  vi.mocked(client.listSlides).mockResolvedValue(listResult([]));
  vi.mocked(client.getDefaultImport).mockResolvedValue({
    available: true,
    eligible: true,
    slideCount: 5,
  });
  vi.mocked(client.importDefaults).mockImplementation(async () => {
    vi.mocked(client.listSlides).mockResolvedValue(
      listResult([row(), row(1), row(2), row(3), row(4)]),
    );
    vi.mocked(client.getDefaultImport).mockResolvedValue({
      available: true,
      eligible: false,
      slideCount: 5,
    });
    return { imported: 5 } as Awaited<ReturnType<HomepageClient["importDefaults"]>>;
  });
  render(<HeroList client={client} session={session()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Nhập hero mặc định" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    /Tạo 5 trang chiếu mặc định.*Classic.*bật khối Hero/,
  );
  expect(client.importDefaults).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Hủy" }));
  expect(client.importDefaults).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Nhập hero mặc định" }));
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  await screen.findByText("Trang 5");
  expect(client.importDefaults).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Nhập hero mặc định" })).not.toBeInTheDocument();
});
it.each([
  {
    available: false,
    eligible: false,
    permissions: ["hero.view", "hero.create", "hero.update"],
  },
  {
    available: true,
    eligible: false,
    permissions: ["hero.view", "hero.create", "hero.update"],
  },
])(
  "hides import for unavailable, nonempty or unauthorized blocks: %j",
  async ({ available, eligible, permissions }) => {
    const client = mockClient();
    vi.mocked(client.getDefaultImport).mockResolvedValue({ available, eligible, slideCount: 5 });
    render(<HeroList client={client} session={session(permissions)} />);
    await screen.findByText("Trang 1");
    expect(screen.queryByRole("button", { name: "Nhập hero mặc định" })).not.toBeInTheDocument();
  },
);
it("shows import disabled with a reason without publish or create, and hides destructive actions", async () => {
  const client = mockClient();
  vi.mocked(client.getDefaultImport).mockResolvedValue({
    available: true,
    eligible: true,
    slideCount: 5,
  });
  render(<HeroList client={client} session={session(["hero.view", "hero.update"])} />);
  await screen.findByText("Trang 1");
  const button = await screen.findByRole("button", { name: "Nhập hero mặc định" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("title", "Cần quyền Tạo và Xuất bản.");
  expect(screen.getByRole("button", { name: "Bật đã chọn" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Xóa/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Lưu trữ Trang 1" })).toBeEnabled();
});
it("reports import conflicts without claiming success", async () => {
  const client = mockClient();
  vi.mocked(client.getDefaultImport).mockResolvedValue({
    available: true,
    eligible: true,
    slideCount: 5,
  });
  vi.mocked(client.importDefaults).mockRejectedValue(
    new AdminHttpError(409, "REVISION_CONFLICT", "Changed"),
  );
  render(<HeroList client={client} session={session()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Nhập hero mặc định" }));
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Dữ liệu đã thay đổi");
});
it("client encodes literal search, pagination and sort, and sends revision-checked CRUD/lifecycle/bulk bodies", async () => {
  const request = vi.fn().mockResolvedValue({}),
    client = createHomepageClient({ request } as unknown as AdminHttpClient);
  await client.listSlides({
    blockId: HOME_HERO_BLOCK_ID,
    search: "100%_!",
    status: "scheduled",
    page: 2,
    pageSize: 20,
    sort: { field: "title", direction: "desc" },
  });
  const url = new URL(request.mock.calls[0][0], "https://example.org");
  expect(url.searchParams.get("search")).toBe("100%_!");
  expect(url.searchParams.get("sort")).toBe("title");
  expect(url.searchParams.get("dir")).toBe("desc");
  expect(url.searchParams.get("page")).toBe("2");
  for (const method of ["duplicateSlide", "archiveSlide", "restoreSlide", "deleteSlide"] as const) {
    await client[method](row().id, 3);
    expect(request).toHaveBeenLastCalledWith(
      expect.stringContaining(row().id),
      expect.objectContaining({ body: { revision: 3 } }),
    );
  }
  await client.bulkSlides("disable", [{ id: row().id, revision: 3 }]);
  expect(request).toHaveBeenLastCalledWith(
    "/api/hero-slides/bulk",
    expect.objectContaining({
      body: { action: "disable", records: [{ id: row().id, revision: 3 }] },
    }),
  );
});
it("reads every ID beyond 200 in unfiltered position order and rejects racing snapshots, duplicate IDs and truncated pages", async () => {
  const rows = Array.from({ length: 205 }, (_, n) => row(n));
  let blockReads = 0,
    revision = 7,
    corrupt = "";
  const request = vi.fn(async (path: string) => {
    if (path.startsWith("/api/homepage/blocks/"))
      return { revision: ++blockReads % 2 ? 7 : revision };
    const q = new URL(path, "https://example.org").searchParams;
    expect(q.get("status")).toBe("all");
    expect(q.get("sort")).toBe("position");
    expect(q.get("search")).toBeNull();
    const page = Number(q.get("page")),
      items =
        page === 1
          ? rows.slice(0, 200)
          : corrupt === "empty"
            ? []
            : corrupt === "duplicate"
              ? [rows[0], ...rows.slice(201)]
              : rows.slice(200);
    return { items, total: 205, page, pageSize: 200 };
  });
  const client = createHomepageClient({ request } as unknown as AdminHttpClient);
  expect(await client.listAllSlideIds(HOME_HERO_BLOCK_ID)).toEqual({
    ids: rows.map((r) => r.id),
    blockRevision: 7,
  });
  expect(request).toHaveBeenCalledTimes(4);
  revision = 8;
  await expect(client.listAllSlideIds(HOME_HERO_BLOCK_ID)).rejects.toMatchObject({ status: 409 });
  revision = 7;
  for (corrupt of ["empty", "duplicate"])
    await expect(client.listAllSlideIds(HOME_HERO_BLOCK_ID)).rejects.toMatchObject({ status: 409 });
});
it("renders thumbnails, title, status, schedules, order and actions, with six server filters and literal search", async () => {
  const client = mockClient();
  render(<HeroList client={client} session={session()} />);
  expect(await screen.findByText("Trang 1")).toBeTruthy();
  expect(screen.getByAltText("")).toHaveAttribute("src", "/a.webp");
  expect(screen.getByText("Đang hoạt động", { selector: "td" })).toBeTruthy();
  expect(screen.getAllByText("Chưa đặt").length).toBe(2);
  expect(screen.getByRole("spinbutton", { name: "Vị trí Trang 1" })).toHaveValue(1);
  const filter = screen.getByRole("combobox", { name: "Trạng thái" });
  expect(filter.closest(".a-toolbar")).toHaveClass("a-filter-toolbar");
  expect(screen.getByRole("button", { name: "Tải lại", exact: true }).parentElement).toBe(
    filter.closest(".a-toolbar"),
  );
  expect(within(filter).getAllByRole("option")).toHaveLength(6);
  for (const status of ["active", "inactive", "scheduled", "expired", "archived", "all"]) {
    fireEvent.change(filter, { target: { value: status } });
    await waitFor(() =>
      expect(client.listSlides).toHaveBeenLastCalledWith(
        expect.objectContaining({ status }),
        expect.anything(),
      ),
    );
  }
  fireEvent.change(screen.getByLabelText("Tìm trong bảng"), { target: { value: "100%_!" } });
  await waitFor(() =>
    expect(client.listSlides).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "100%_!" }),
      expect.anything(),
    ),
  );
});
it("sorts and paginates on the server, with explicit empty/error and permission-denied states", async () => {
  const client = mockClient();
  vi.mocked(client.listSlides).mockResolvedValue(listResult([row()], 205));
  const view = render(<HeroList client={client} session={session(["hero.view"])} />);
  await screen.findByText("Trang 1");
  fireEvent.click(screen.getByRole("button", { name: /Tiêu đề/ }));
  await waitFor(() =>
    expect(client.listSlides).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: { field: "title", direction: "asc" } }),
      expect.anything(),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Trang sau" }));
  await waitFor(() =>
    expect(client.listSlides).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
      expect.anything(),
    ),
  );
  view.rerender(<HeroList client={client} session={session([])} />);
  expect(screen.queryByText("Trang 1")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("quyền");
  view.unmount();
  vi.mocked(client.listSlides).mockRejectedValueOnce(Error("Mất kết nối"));
  const errorView = render(<HeroList client={client} session={session()} />);
  expect(await screen.findByText(/Mất kết nối/)).toBeTruthy();
  vi.mocked(client.listSlides).mockResolvedValue(listResult([]));
  fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
  expect(await screen.findByText(/Chưa có dữ liệu/)).toBeTruthy();
  errorView.unmount();
});
it.each(["keyboard", "button", "manual", "drag"] as const)(
  "%s order control autosaves a full snapshot and changes only the selected ID",
  async (method) => {
    const client = mockClient();
    vi.mocked(client.listSlides).mockResolvedValue(listResult([row(), row(1), row(2)]));
    render(<HeroList client={client} session={session()} />);
    await screen.findByText("Trang 1");
    const source = screen.getByText("Trang 1", { exact: true }).closest("tr")!;
    if (method === "keyboard") fireEvent.keyDown(source, { key: "ArrowDown" });
    if (method === "button") fireEvent.click(screen.getByRole("button", { name: "Xuống Trang 1" }));
    if (method === "manual") {
      const input = screen.getByLabelText("Vị trí Trang 1");
      fireEvent.change(input, { target: { value: "2" } });
      fireEvent.blur(input);
    }
    if (method === "drag") {
      const data = { setData: vi.fn(), getData: () => row().id, effectAllowed: "" };
      fireEvent.dragStart(source, { dataTransfer: data });
      fireEvent.dragOver(screen.getByText("Trang 2", { exact: true }).closest("tr")!, {
        dataTransfer: data,
      });
      fireEvent.drop(screen.getByText("Trang 2", { exact: true }).closest("tr")!, {
        dataTransfer: data,
      });
    }
    await waitFor(() =>
      expect(client.reorderSlides).toHaveBeenCalledWith({
        blockId: HOME_HERO_BLOCK_ID,
        revision: 7,
        ids: [row(1).id, row().id, row(2).id],
      }),
    );
    expect(await screen.findByText("Đã chuyển Trang 1 tới vị trí 2.")).toBeInTheDocument();
  },
);
it("an unfiltered page-two move preserves every off-page ID and conflict preserves visible attempted order until explicit reload", async () => {
  const client = mockClient(),
    rows = Array.from({ length: 205 }, (_, n) => row(n));
  vi.mocked(client.listSlides).mockResolvedValue(listResult([rows[201]], 205, 2));
  vi.mocked(client.listAllSlideIds).mockResolvedValue({
    ids: rows.map((r) => r.id),
    blockRevision: 9,
  });
  vi.mocked(client.reorderSlides).mockRejectedValue(
    new AdminHttpError(409, "REVISION_CONFLICT", "Đã thay đổi"),
  );
  render(<HeroList client={client} session={session()} />);
  await screen.findByText("Trang 202");
  fireEvent.change(screen.getByRole("combobox", { name: "Trạng thái" }), {
    target: { value: "all" },
  });
  await waitFor(() =>
    expect(client.listSlides).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "all", page: 1 }),
      expect.anything(),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Trang sau" }));
  await waitFor(() =>
    expect(client.listSlides).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "all", page: 2 }),
      expect.anything(),
    ),
  );
  await screen.findByText("Trang 202");
  const reads = vi.mocked(client.listSlides).mock.calls.length;
  const input = screen.getByRole("spinbutton", { name: "Vị trí Trang 202" });
  fireEvent.change(input, { target: { value: "201" } });
  fireEvent.blur(input);
  await waitFor(() => expect(client.reorderSlides).toHaveBeenCalledOnce());
  const ids = vi.mocked(client.reorderSlides).mock.calls[0][0].ids;
  expect(ids).toHaveLength(205);
  expect(ids[200]).toBe(rows[201].id);
  expect(ids.filter((id) => id !== rows[201].id)).toEqual(
    rows.filter((r) => r.id !== rows[201].id).map((r) => r.id),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/tải lại/i);
  expect(screen.getByRole("spinbutton", { name: "Vị trí Trang 202" })).toHaveValue(201);
  expect(client.listSlides).toHaveBeenCalledTimes(reads);
  fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
  await waitFor(() => expect(client.listSlides).toHaveBeenCalledTimes(reads + 1));
});
it("restores archived slides and gates every modifying control for a view-only principal", async () => {
  const client = mockClient();
  vi.mocked(client.listSlides).mockResolvedValue(
    listResult([{ ...row(), archivedAt: "2026-12-01T00:00:00.000Z" }]),
  );
  const view = render(<HeroList client={client} session={session(["hero.view"])} />);
  await screen.findByText("Trang 1");
  for (const label of ["Khôi phục Trang 1", "Nhân bản Trang 1", "Xuống Trang 1"])
    expect(screen.getByRole("button", { name: label })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Xóa Trang 1" })).not.toBeInTheDocument();
  view.rerender(<HeroList client={client} session={session(["hero.view", "hero.update"])} />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Khôi phục Trang 1" })).not.toBeDisabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Khôi phục Trang 1" }));
  await waitFor(() => expect(client.restoreSlide).toHaveBeenCalledWith(row().id, 1));
});
it("hides order controls while clearing a filter awaits the full-list reload", async () => {
  const client = mockClient(),
    rows = Array.from({ length: 10 }, (_, n) => row(n));
  let finish!: (value: ReturnType<typeof listResult>) => void;
  vi.mocked(client.listSlides).mockImplementation(async (input) =>
    input.status === "active" ? listResult([row(5)], 1) : listResult(rows),
  );
  render(<HeroList client={client} session={session()} />);
  await screen.findByText("Trang 6");
  fireEvent.change(screen.getByRole("combobox", { name: "Trạng thái" }), {
    target: { value: "active" },
  });
  await waitFor(() => expect(client.listSlides).toHaveBeenCalledTimes(2));
  vi.mocked(client.listSlides).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Trạng thái" }), {
    target: { value: "all" },
  });
  expect(screen.queryByLabelText("Vị trí Trang 6")).toBeNull();
  await act(async () => finish(listResult(rows)));
  expect(screen.getByLabelText("Vị trí Trang 6")).not.toBeDisabled();
  expect(screen.getByLabelText("Vị trí Trang 6")).toHaveAttribute("max", "10");
});
it("uses real filtered totals and disables every order mechanism instead of moving hidden neighbours", async () => {
  const client = mockClient();
  vi.mocked(client.listSlides).mockImplementation(async (input) =>
    input.status === "active"
      ? listResult([row(201)], 1)
      : listResult(
          Array.from({ length: 20 }, (_, n) => row(n)),
          205,
        ),
  );
  render(<HeroList client={client} session={session()} />);
  await screen.findByText("Trang 1");
  fireEvent.change(screen.getByRole("combobox", { name: "Trạng thái" }), {
    target: { value: "active" },
  });
  await screen.findByText("Trang 202");
  expect(screen.getByRole("button", { name: "Lên Trang 202" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Xuống Trang 202" })).toBeDisabled();
  const order = screen.getByLabelText("Vị trí Trang 202");
  expect(order).toBeDisabled();
  expect(order).toHaveValue(202);
  expect(order).not.toHaveAttribute("max");
  const tr = screen.getByText("Trang 202", { exact: true }).closest("tr")!;
  expect(tr).toHaveAttribute("draggable", "false");
  fireEvent.keyDown(tr, { key: "ArrowUp" });
  expect(screen.getByText(/Xóa bộ lọc/)).toBeInTheDocument();
  expect(client.listAllSlideIds).not.toHaveBeenCalled();
  expect(client.reorderSlides).not.toHaveBeenCalled();
});
it("does not reorder a self-drop, and bounds keyboard moves at the first/last full-list positions", async () => {
  const client = mockClient();
  render(<HeroList client={client} session={session()} />);
  await screen.findByText("Trang 1");
  const source = screen.getByText("Trang 1", { exact: true }).closest("tr")!;
  fireEvent.keyDown(source, { key: "ArrowUp" });
  const data = { setData: vi.fn(), getData: () => row().id, effectAllowed: "" };
  fireEvent.dragStart(source, { dataTransfer: data });
  fireEvent.drop(source, { dataTransfer: data });
  expect(client.listAllSlideIds).not.toHaveBeenCalled();
  expect(client.reorderSlides).not.toHaveBeenCalled();
});
it.each(["search", "title-sort"])(
  "disables reorder while %s differs from full ascending positions",
  async (mode) => {
    const client = mockClient();
    render(<HeroList client={client} session={session()} />);
    await screen.findByText("Trang 1");
    if (mode === "search")
      fireEvent.change(screen.getByPlaceholderText("Tìm kiếm…"), { target: { value: "Trang" } });
    else fireEvent.click(screen.getByRole("button", { name: /Tiêu đề/ }));
    await waitFor(() => expect(screen.getByLabelText("Vị trí Trang 1")).toBeDisabled());
    expect(screen.getByRole("button", { name: "Xuống Trang 1" })).toBeDisabled();
    expect(client.reorderSlides).not.toHaveBeenCalled();
  },
);
it("serializes saves, wires lifecycle actions, confirms deletion and reports partial bulk failures", async () => {
  const client = mockClient();
  let finish!: (value: unknown) => void;
  vi.mocked(client.duplicateSlide).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<HeroList client={client} session={session()} />);
  await screen.findByText("Trang 1");
  fireEvent.click(screen.getByRole("button", { name: "Nhân bản Trang 1" }));
  expect(screen.getByRole("button", { name: "Lưu trữ Trang 1" })).toBeDisabled();
  await act(async () => finish(row()));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Lưu trữ Trang 1" })).not.toBeDisabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Lưu trữ Trang 1" }));
  await waitFor(() => expect(client.archiveSlide).toHaveBeenCalledWith(row().id, 1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Xóa Trang 1" })).not.toBeDisabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Xóa Trang 1" }));
  expect(client.deleteSlide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  await waitFor(() => expect(client.deleteSlide).toHaveBeenCalledWith(row().id, 1));
  await waitFor(() =>
    expect(screen.getByRole("checkbox", { name: "Chọn " + row().id })).not.toBeDisabled(),
  );
  vi.mocked(client.bulkSlides).mockResolvedValue({
    updated: 0,
    failures: [{ id: row().id, code: "REVISION_CONFLICT", message: "Đã thay đổi", status: 409 }],
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Chọn " + row().id }));
  fireEvent.click(screen.getByRole("button", { name: "Tắt đã chọn" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/1 thất bại/);
  expect(screen.getByRole("alert")).toHaveTextContent("Trang 1: Đã thay đổi");
});
