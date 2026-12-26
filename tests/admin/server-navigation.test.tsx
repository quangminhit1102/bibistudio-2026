import { afterEach, expect, test, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminProvider, useAdmin } from "../../src/features/admin/services/context";
import { AdminLayout } from "../../src/features/admin/shell/admin-layout";
import { createHttpAuthService } from "../../src/features/admin/accounts/auth/http-service";
import { createAdminHttp } from "../../src/lib/admin-http";
import { profile, grant, json, immediateLock } from "./helpers/http-client";
import { filterNavigation, canAccessAdminPath } from "../../src/features/admin/shell/navigation";
const router = vi.hoisted(() => ({
  pathname: "/admin/analytics/visitors",
  navigate: vi.fn(),
  page: undefined as undefined | (() => React.ReactNode),
}));
afterEach(() => vi.unstubAllGlobals());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => router.navigate,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: router.pathname } }),
  Outlet: () => router.page?.() ?? <p>Dữ liệu khách truy cập</p>,
  Link: ({ to, children, ...props }: React.PropsWithChildren<{ to: string }>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

test("visitor-only server session sees its identity and logout with own profile but no search/dashboard shortcuts", async () => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input) =>
      json(new URL(String(input)).pathname.endsWith("profile") ? profile : grant("memory-user")),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <AdminLayout />
      </AdminProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Dữ liệu khách truy cập")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Bảng điều khiển" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Tìm kiếm/ })).not.toBeInTheDocument();
  const account = screen.getAllByRole("button", { name: "Tài khoản Người dùng" });
  await userEvent.setup().click(account[0]);
  expect(screen.getByRole("menuitem", { name: "Đăng xuất" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Hồ sơ" })).toBeInTheDocument();
  view.unmount();
  query.clear();
});

test("role-view permission opens Roles without inventing account-view authority", () => {
  const session = {
    kind: "http" as const,
    userId: profile.id,
    principal: { ...profile, permissions: ["role.view"] },
  };
  const paths = filterNavigation(session).flatMap((group) => group.items.map((item) => item.path));
  expect(paths).toContain("/admin/accounts/roles");
  expect(paths).not.toContain("/admin/accounts/users");
  expect(canAccessAdminPath(session, "/admin/accounts/roles")).toBe(true);
  expect(canAccessAdminPath(session, "/admin/accounts/users")).toBe(false);
});
test("no-role session can open its own profile and gets a usable home destination", async () => {
  localStorage.clear();
  router.pathname = "/admin";
  router.navigate.mockClear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const empty = { ...profile, roleIds: [], roles: [], permissions: [] };
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input) =>
      json(String(input).endsWith("/profile") ? empty : { ...grant("token"), profile: empty }),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <AdminLayout />
      </AdminProvider>
    </QueryClientProvider>,
  );
  await vi.waitFor(() =>
    expect(router.navigate).toHaveBeenCalledWith({
      to: "/admin/settings/profile",
      replace: true,
    }),
  );
  router.pathname = "/admin/settings/profile";
  view.rerender(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <AdminLayout />
      </AdminProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Dữ liệu khách truy cập")).toBeInTheDocument();
  view.unmount();
  query.clear();
  router.pathname = "/admin/analytics/visitors";
});

test("a page keeps what was typed when the signed-in user's profile changes", async () => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  router.pathname = "/admin/settings/profile";
  function Page() {
    const runtime = useAdmin();
    return (
      <>
        <input aria-label="Nháp" />
        <button
          onClick={() =>
            runtime.session?.kind === "http" &&
            runtime.applyProfile({
              ...runtime.session.principal,
              displayName: "Tên mới",
              revision: runtime.session.principal.revision + 1,
            })
          }
        >
          Đổi hồ sơ
        </button>
      </>
    );
  }
  router.page = () => <Page />;
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input) =>
      json(new URL(String(input)).pathname.endsWith("profile") ? profile : grant("memory-user")),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <AdminLayout />
      </AdminProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup(),
    draft = await screen.findByLabelText("Nháp");
  await user.type(draft, "chưa lưu");
  await user.click(screen.getByRole("button", { name: "Đổi hồ sơ" }));
  expect(await screen.findAllByRole("button", { name: "Tài khoản Tên mới" })).not.toHaveLength(0);
  expect(screen.getByLabelText("Nháp")).toBe(draft);
  expect(draft).toHaveValue("chưa lưu");
  view.unmount();
  query.clear();
  router.page = undefined;
  router.pathname = "/admin/analytics/visitors";
});

function tabletSession(path: string, userId = profile.id, ready = true, sales = true) {
  router.pathname = path;
  router.navigate.mockClear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("768px"),
    addEventListener() {},
    removeEventListener() {},
  }));
  const client = createAdminHttp({ origin: "http://localhost" });
  vi.spyOn(client, "restore").mockResolvedValue({
    ...profile,
    id: userId,
    permissions: [...profile.permissions, "customers.view", ...(sales ? ["sales.view"] : [])],
  });
  vi.spyOn(client, "request").mockResolvedValue({ ready });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <AdminLayout />
      </AdminProvider>
    </QueryClientProvider>,
  );
  return () => {
    view.unmount();
    query.clear();
    router.pathname = "/admin/analytics/visitors";
  };
}

test("tablet workspace icons have hover and focus labels, and remember each menu", async () => {
  localStorage.clear();
  const sales = "/admin/erp/sales-orders";
  const website = "/admin/analytics/visitors";
  const close = tabletSession(sales);
  const user = userEvent.setup();
  const business = await screen.findByRole("link", { name: "Kinh doanh (ERP)" });
  expect(business).toHaveAttribute("href", sales);
  expect(business).not.toHaveAttribute("title");
  await user.hover(business);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Kinh doanh (ERP)");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  await user.unhover(business);
  const web = screen.getByRole("link", { name: "Website" });
  act(() => web.focus());
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Website");
  expect(router.navigate).not.toHaveBeenCalled();
  close();
  const reopen = tabletSession("/admin");
  await vi.waitFor(() =>
    expect(router.navigate).toHaveBeenCalledWith({ to: sales, replace: true }),
  );
  reopen();
  const direct = tabletSession(website);
  expect(await screen.findByRole("link", { name: "Kinh doanh (ERP)" })).toHaveAttribute(
    "href",
    sales,
  );
  expect(router.navigate).not.toHaveBeenCalled();
  direct();
  const back = tabletSession("/admin/");
  await vi.waitFor(() =>
    expect(router.navigate).toHaveBeenCalledWith({ to: website, replace: true }),
  );
  back();
});

test.each(["other user", "ERP offline", "permission removed", "invalid storage"])(
  "saved ERP destination is ignored for %s",
  async (reason) => {
    localStorage.clear();
    const value =
      reason === "invalid storage" ? "/admin/erp/customers/new?x=1" : "/admin/erp/sales-orders";
    localStorage.setItem("bibi-admin:last-menu:v1:http:" + profile.id, value);
    const close = tabletSession(
      "/admin",
      reason === "other user" ? "another" : profile.id,
      reason !== "ERP offline",
      reason !== "permission removed",
    );
    await vi.waitFor(() =>
      expect(router.navigate).toHaveBeenCalledWith({
        to: "/admin/analytics/visitors",
        replace: true,
      }),
    );
    expect(router.navigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: value }));
    close();
  },
);
