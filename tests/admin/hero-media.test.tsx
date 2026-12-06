import { it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MediaPicker from "../../src/features/admin/content/components/media-picker";
import { validateMediaUpload } from "../../src/features/admin/content/media/limits";
import { createMediaService } from "../../src/features/admin/content/media/service";
import type { AdminStore, DemoSession } from "../../src/features/admin/services/contracts";
const state = vi.hoisted(() => ({
  permissions: ["homepage.view", "homepage.update"],
  upload: vi.fn(),
  scope: "",
}));
vi.mock("../../src/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: { kind: "http", principal: { fullAccess: false, permissions: state.permissions } },
    http: { uploadMedia: state.upload },
  }),
  useEntity: (_e: unknown, _q: unknown, scope: string) => {
    state.scope = scope;
    return { data: { items: [{ id: "old", name: "Old image" }] } };
  },
}));
vi.mock("../../src/features/admin/content/components/media-image", () => ({
  MediaImage: ({ id }: { id: string }) => <img alt={id} />,
}));
afterEach(() => {
  vi.clearAllMocks();
  state.permissions = ["homepage.view", "homepage.update"];
});
const webp = () => {
  const bytes = new Uint8Array(24);
  bytes.set(new TextEncoder().encode("RIFF"));
  bytes.set(new TextEncoder().encode("WEBP"), 8);
  return new File([bytes], "hero.webp", { type: "image/webp" });
};
it("HTTP upload accepts WebP signatures and rejects spoofed, empty and oversized files", async () => {
  await expect(validateMediaUpload(webp())).resolves.toBeUndefined();
  for (const file of [
    new File(["bad"], "bad.webp", { type: "image/webp" }),
    new File([], "empty.webp", { type: "image/webp" }),
    new File([new Uint8Array(2097153)], "large.webp", { type: "image/webp" }),
  ])
    await expect(validateMediaUpload(file)).rejects.toThrow();
});
it("homepage picker selects existing IDs and an updater uploads a replacement without changing callback semantics", async () => {
  const onChange = vi.fn();
  state.upload.mockResolvedValue({ id: "new" });
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MediaPicker value={[]} max={1} scope="homepage" onChange={onChange} />
    </QueryClientProvider>,
  );
  expect(state.scope).toBe("homepage");
  fireEvent.click(screen.getByText("Chọn từ thư viện"));
  fireEvent.click(screen.getByText("Old image"));
  expect(onChange).toHaveBeenCalledWith(["old"]);
  const input = view.container.querySelector("input[type=file]")!;
  expect(input).toHaveAttribute("accept", expect.stringContaining("image/webp"));
  fireEvent.change(input, { target: { files: [webp()] } });
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(["new"]));
});
it("homepage viewers cannot upload and local homepage update grants can import", async () => {
  state.permissions = ["homepage.view"];
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MediaPicker value={[]} scope="homepage" onChange={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Nhập ảnh cục bộ")).toBeDisabled();
  fireEvent.change(view.container.querySelector("input")!, { target: { files: [webp()] } });
  await Promise.resolve();
  expect(state.upload).not.toHaveBeenCalled();
  const store = {
    generation: 0,
    importMedia: vi.fn().mockResolvedValue(undefined),
  } as unknown as AdminStore;
  const session = {
    kind: "http",
    userId: "u",
    principal: { fullAccess: false, permissions: ["homepage.update"] },
  } as DemoSession;
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 40, height: 60, close }));
  await expect(
    createMediaService(store, () => session, "homepage").import([webp()]),
  ).resolves.toHaveLength(1);
  expect(close).toHaveBeenCalled();
  vi.unstubAllGlobals();
});
