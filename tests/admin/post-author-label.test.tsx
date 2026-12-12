import { expect, it, vi } from "vitest";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEditorSession } from "@/features/admin/shared/forms/editor-session";
import { createHttpEntityService } from "@/features/admin/services/http-entity-service";
import type { AdminHttpClient } from "@/lib/admin-http";
import type { DemoSession } from "@/features/admin/services/contracts";
import { RecordDetail } from "@/features/admin/shared/record-editor";
import { postConfig } from "@/features/admin/content/config";
const state = vi.hoisted(() => ({
  session: {
    kind: "http",
    userId: "writer",
    principal: { displayName: "Người đang viết", username: "writer" },
  } as DemoSession,
  create: vi.fn(async (_input: unknown) => ({})),
  user: { name: "Người viết demo", username: "demo-writer" },
  row: undefined as Record<string, unknown> | undefined,
}));
vi.mock("@/features/admin/services/context", () => ({
  useAdmin: () => ({
    session: state.session,
    service: () => ({ create: state.create }),
    store: { get: async () => state.user },
  }),
  useRole: () => ({ data: undefined }),
  useRecord: () => ({ data: state.row, isPending: false }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: React.PropsWithChildren) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
}));
vi.mock("@/features/admin/accounts/permissions", () => ({ can: () => true }));
vi.mock("@/features/admin/shared/forms/unsaved-guard", () => ({
  useUnsavedChanges: () => ({ status: "idle" }),
}));
const mount = () => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const hook = renderHook(() => useEditorSession("posts"), {
    wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>,
  });
  return { ...hook, query };
};
it("attributes new posts to the HTTP user without sending the display label as content", async () => {
  const { result, query } = mount();
  expect(result.current.initial.authorLabel).toBe("Người đang viết");
  await act(async () => result.current.save({ title: "Bài", slug: "bai", content: "Nội dung" }));
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ authorId: "writer" }));
  expect(state.create.mock.calls[0][0]).not.toHaveProperty("authorLabel");
  query.clear();
});
it("resolves the current demo account, including its username fallback", async () => {
  state.session = { userId: "demo-writer", roleId: "writer" };
  state.user = { name: "", username: "demo-writer" };
  const { result, query } = mount();
  await waitFor(() => expect(result.current.initial.authorLabel).toBe("demo-writer"));
  query.clear();
});
it("does not send server-derived author labels when duplicating or updating a post", async () => {
  const request = vi.fn(async (_path: string, _options?: { body?: unknown }) => ({}));
  const service = createHttpEntityService({ request } as unknown as AdminHttpClient, "posts");
  const copied = { title: "Bài", authorId: "writer", authorLabel: "Người viết" };
  await service.create(copied as never);
  expect(request.mock.calls[0][1]?.body).not.toHaveProperty("authorLabel");
  await service.update("post", copied, 1);
  expect(request.mock.calls[1][1]?.body).not.toHaveProperty("authorLabel");
});
it("shows the author label instead of its ID on post detail", () => {
  state.row = {
    id: "post",
    title: "Bài",
    authorId: "private-user-id",
    authorLabel: "Người viết bài",
  };
  render(<RecordDetail config={postConfig} id="post" listHref="/admin/content/posts" />);
  expect(screen.getByText("Người viết bài")).toBeInTheDocument();
  expect(screen.getByText("Tác giả")).toBeInTheDocument();
  expect(screen.queryByText("private-user-id")).not.toBeInTheDocument();
});
