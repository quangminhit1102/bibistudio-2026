import { beforeEach, expect, it, vi } from "vitest";
import { renderHook, act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEditorSession } from "../../src/features/admin/shared/forms/editor-session";
import ComposeEditor from "../../src/features/admin/shared/forms/compose-editor";
import { productConfig } from "../../src/features/admin/products/config";
import { postConfig } from "../../src/features/admin/content/config";
const state = vi.hoisted(() => ({
  row: {
    id: "p",
    name: "Original",
    revision: 1,
    createdAt: "x",
    updatedAt: "x",
    seoTitle: "VI title",
    seoDescription: "VI description",
    seoTitleEn: "Old EN",
    seoDescriptionEn: "Old EN description",
  } as Record<string, unknown>,
  update: vi.fn(async () => {}),
  navigate: vi.fn(),
  notice: vi.fn(),
  dirty: false,
}));
const originalRow = { ...state.row };
beforeEach(() => {
  state.row = { ...originalRow };
  state.dirty = false;
});
it.each([{ title: "VI changed" }, { titleEn: "" }, { contentEn: "" }])(
  "sends only changed post fields, retaining explicit EN clears: %j",
  async (changes) => {
    state.update.mockClear();
    state.row = {
      ...postConfig.defaults,
      id: "p",
      revision: 7,
      title: "VI",
      slug: "vi",
      titleEn: "English",
      content: "VI".repeat(150000),
      contentEn: "EN".repeat(150000),
    };
    const query = new QueryClient();
    const { result } = renderHook(() => useEditorSession("posts", "p"), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={query}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => result.current.save({ ...state.row, ...changes }));
    expect(state.update).toHaveBeenCalledWith("p", changes, 7);
    expect(JSON.stringify(state.update.mock.calls[0][1]).length).toBeLessThan(512 * 1024);
    query.clear();
  },
);
it("does not send a revision-only unchanged post update", async () => {
  state.update.mockClear();
  state.row = { ...postConfig.defaults, id: "p", revision: 7, title: "VI", slug: "vi" };
  const query = new QueryClient();
  const { result } = renderHook(() => useEditorSession("posts", "p"), {
    wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>,
  });
  await act(async () => result.current.save({ ...state.row }));
  expect(state.update).not.toHaveBeenCalled();
  query.clear();
});
it("preserves the dirty post and captured revision when a partial save fails", async () => {
  state.update.mockClear();
  state.row = {
    ...postConfig.defaults,
    id: "p",
    revision: 7,
    title: "VI",
    slug: "vi",
    titleEn: "English",
  };
  state.update.mockRejectedValueOnce(new Error("Dữ liệu đã thay đổi."));
  const query = new QueryClient();
  const { result } = renderHook(() => useEditorSession("posts", "p"), {
    wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>,
  });
  act(() => result.current.dirtyChanged(true));
  await act(async () => {
    await expect(result.current.save({ ...state.row, title: "Edited" })).rejects.toThrow(
      "Dữ liệu đã thay đổi.",
    );
  });
  expect(state.update).toHaveBeenCalledWith("p", { title: "Edited" }, 7);
  expect(state.dirty).toBe(true);
  expect(result.current.initial.titleEn).toBe("English");
  query.clear();
});
it.each(["Edited EN", ""])(
  "sends only the changed product EN override with its captured revision: %j",
  async (seoTitleEn) => {
    state.update.mockClear();
    state.row = { ...state.row, revision: 7 };
    const query = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={query}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useEditorSession("products", "p"), { wrapper });
    await act(async () => result.current.save({ ...state.row, seoTitleEn }));
    expect(state.update).toHaveBeenCalledWith("p", { seoTitleEn }, 7);
    query.clear();
  },
);
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { userId: "u", roleId: "super-admin" },
    service: () => ({ update: state.update, list: async () => ({ items: [], total: 0 }) }),
    ensure: async () => {},
    store: { list: async () => [] },
  }),
  useRecord: () => ({ data: state.row, isPending: false, error: null }),
  useRole: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));
vi.mock("../../src/features/admin/shared/ui/primitives", async (original) => ({
  ...(await original<typeof import("../../src/features/admin/shared/ui/primitives")>()),
  useNotice: () => state.notice,
}));
vi.mock("../../src/features/admin/content/components/media-picker", () => ({
  default: () => null,
}));
vi.mock("../../src/features/admin/shared/forms/unsaved-guard", () => ({
  useUnsavedChanges: (dirty: boolean) => {
    state.dirty = dirty;
    return { status: "idle" };
  },
}));
it("holds the original revision across refetches and excludes protected input fields", async () => {
  state.update.mockClear();
  state.row = { ...state.row, revision: 1 };
  const query = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={query}>{children}</QueryClientProvider>
  );
  const { result, rerender } = renderHook(() => useEditorSession("products", "p"), { wrapper });
  act(() => result.current.dirtyChanged(true));
  state.row = { ...state.row, revision: 2 };
  rerender();
  await act(async () =>
    result.current.save({ name: "Changed", revision: 99, reserved: 100, id: "other" }),
  );
  expect(state.update).toHaveBeenCalledWith("p", expect.objectContaining({ name: "Changed" }), 1);
  expect(state.update.mock.calls[0][1]).not.toHaveProperty("reserved");
  expect(state.update.mock.calls[0][1]).not.toHaveProperty("revision");
  expect(state.dirty).toBe(false);
  query.clear();
});

it("completes an unchanged product save without sending a revision-only update", async () => {
  state.update.mockClear();
  const query = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={query}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useEditorSession("products", "p"), { wrapper });
  act(() => result.current.dirtyChanged(true));
  await act(async () => result.current.save({ ...state.row }));
  expect(state.update).not.toHaveBeenCalled();
  expect(state.dirty).toBe(false);
  query.clear();
});

it("omits empty legacy EN fields from a real VI-only update", async () => {
  state.update.mockClear();
  state.row = { ...state.row, revision: 7 };
  delete state.row.seoTitleEn;
  delete state.row.seoDescriptionEn;
  const query = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={query}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useEditorSession("products", "p"), { wrapper });
  await act(async () =>
    result.current.save({ ...state.row, name: "Changed VI", seoTitleEn: "", seoDescriptionEn: "" }),
  );
  expect(state.update).toHaveBeenCalledWith("p", { name: "Changed VI" }, 7);
  query.clear();
});

it.each(["Lưu thay đổi", "Lưu nháp"])(
  "finishes %s on an unchanged legacy draft with the usual toast and list navigation",
  async (button) => {
    state.update.mockClear();
    state.navigate.mockClear();
    state.notice.mockClear();
    state.row = {
      ...productConfig.defaults,
      id: "p",
      revision: 7,
      name: "Sổ",
      slug: "so",
      productCode: "0001",
      productType: "paper",
      collection: "paper",
      status: "draft",
    };
    delete state.row.seoTitleEn;
    delete state.row.seoDescriptionEn;
    const query = new QueryClient();
    render(
      <QueryClientProvider client={query}>
        <ComposeEditor entity="products" id="p" />
      </QueryClientProvider>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: button, exact: true }));
    await waitFor(() => expect(state.notice).toHaveBeenCalledWith("Đã lưu dữ liệu."));
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: "/admin/products/list" }),
    );
    expect(state.update).not.toHaveBeenCalled();
    expect(state.dirty).toBe(false);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    query.clear();
  },
);

it("keeps the draft button's status change for an otherwise unchanged published product", async () => {
  state.update.mockClear();
  state.navigate.mockClear();
  state.notice.mockClear();
  state.row = {
    ...productConfig.defaults,
    id: "p",
    revision: 7,
    name: "Sổ",
    slug: "so",
    productCode: "0001",
    productType: "paper",
    collection: "paper",
    status: "published",
  };
  const query = new QueryClient();
  render(
    <QueryClientProvider client={query}>
      <ComposeEditor entity="products" id="p" />
    </QueryClientProvider>,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Lưu nháp", exact: true }));
  await waitFor(() => expect(state.notice).toHaveBeenCalledWith("Đã lưu dữ liệu."));
  expect(state.update).toHaveBeenCalledWith("p", { status: "draft" }, 7);
  expect(state.navigate).toHaveBeenCalledWith(
    expect.objectContaining({ to: "/admin/products/list" }),
  );
  query.clear();
});
