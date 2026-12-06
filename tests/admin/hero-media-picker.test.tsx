import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MediaPicker from "@/features/admin/content/components/media-picker";
const state = vi.hoisted(() => ({ request: vi.fn(), uploadMedia: vi.fn(), local: vi.fn() }));
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: {
      kind: "http",
      userId: "u",
      principal: {
        revision: 1,
        permissions: ["homepage.view", "homepage.update"],
        fullAccess: false,
      },
    },
    http: { request: state.request, uploadMedia: state.uploadMedia },
  }),
  useEntity: (...args: unknown[]) => {
    state.local(...args);
    return { data: { items: [{ id: "browser-only", name: "Browser-only image" }] } };
  },
}));
vi.mock("@/features/admin/content/components/media-image", () => ({
  MediaImage: ({ alt }: { alt: string }) => <img alt={alt} />,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
function view(onChange = vi.fn()) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = render(
    <QueryClientProvider client={query}>
      <MediaPicker
        scope="homepage"
        serverOnly
        value={[]}
        onChange={onChange}
        max={1}
        showSelection={false}
      />
    </QueryClientProvider>,
  );
  return { ...rendered, onChange };
}
it("lists only authenticated server media and selects an id that resolves on the server", async () => {
  const id = "10000000-0000-4000-8000-000000000009";
  state.request.mockResolvedValue({
    items: [{ id, width: 1920, height: 900, mime: "image/webp" }],
  });
  const { onChange } = view();
  fireEvent.click(screen.getByText("Chọn từ thư viện"));
  fireEvent.click(await screen.findByRole("button", { name: /Ảnh 1920 × 900/ }));
  expect(onChange).toHaveBeenCalledWith([id]);
  expect(state.request).toHaveBeenCalledWith(
    "/api/media",
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(state.local).toHaveBeenCalledWith("media", { page: 1, pageSize: 200 }, "homepage", false);
  expect(screen.queryByText("Browser-only image")).not.toBeInTheDocument();
});
it("does not substitute browser records for an empty server library", async () => {
  state.request.mockResolvedValue({ items: [] });
  view();
  fireEvent.click(screen.getByText("Chọn từ thư viện"));
  await waitFor(() => expect(state.request).toHaveBeenCalled());
  expect(screen.queryByText("Browser-only image")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Chọn ảnh/ })).not.toBeInTheDocument();
});
it("shows a retry on server failure instead of falling back to browser-only media", async () => {
  state.request.mockRejectedValue(new Error("Offline"));
  view();
  fireEvent.click(screen.getByText("Chọn từ thư viện"));
  await screen.findByRole("button", { name: /Thử lại/ });
  expect(screen.queryByText("Browser-only image")).not.toBeInTheDocument();
});
it("uploads selections to the server and returns the persisted id", async () => {
  state.request.mockResolvedValue({ items: [] });
  const id = "10000000-0000-4000-8000-000000000010";
  state.uploadMedia.mockResolvedValue({ id, width: 1920, height: 900, size: 16 });
  const { container, onChange } = view();
  const bytes = new Uint8Array(16);
  bytes.set([137, 80, 78, 71, 13, 10]);
  const file = new File([bytes], "hero.png", { type: "image/png" });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  await waitFor(() => expect(onChange).toHaveBeenCalledWith([id]));
  expect(state.uploadMedia).toHaveBeenCalledWith(file);
});
