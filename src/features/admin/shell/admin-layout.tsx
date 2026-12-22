import { moduleEnabled } from "../modules";
import { useEffect, useState, lazy, Suspense, type CSSProperties } from "react";
import { useSidebarResize } from "./sidebar-resize";
import { BusinessCutover } from "./cutover";
import { CustomerEditorPaused } from "./editor-gate";
import { allowRefresh, lookupError, AdminHttpError } from "@/lib/admin-http";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { getProfile } from "../accounts/profile-service";
import { Outlet, Link, useRouterState, useNavigate } from "@tanstack/react-router";
import { Menu, PanelLeftClose, PanelLeftOpen, Sun, Moon, Search } from "lucide-react";
import { useAdmin, useRole } from "../services/context";
import { can } from "../accounts/permissions";
import { Login } from "../accounts/pages/login";
import { AccountMenu } from "./account-menu";
import { AdminThemeContext } from "../shared/ui/admin-theme";
import {
  workspaceNavigation,
  activeNavigationItem,
  canAccessAdminPath,
  replacementPath,
} from "./navigation";
import { BriefcaseBusiness, Globe } from "lucide-react";
import { useNavigationGroups } from "./navigation-groups";
import { SidebarNavigation } from "./sidebar-navigation";
import { HeaderNotifications } from "../notifications/header-menu";
import { ErrorState } from "../shared/ui/primitives";
import { Button, Modal, NoticeProvider, Skeleton } from "../shared/ui/primitives";
import { site } from "@/platform/site";
const GlobalSearch = lazy(() => import("./global-search"));
export function AdminLayout() {
  const runtime = useAdmin();
  const { session, logout } = runtime;
  const navigate = useNavigate();
  const role = useRole();
  const account = useQuery({
    queryKey: [
      "bibi-admin",
      "session",
      runtime.session?.userId,
      runtime.session?.kind === "http" ? runtime.session.principal.revision : undefined,
    ],
    enabled: !!runtime.session,
    // HTTP sessions already have the account locally, even when offline.
    networkMode: session?.kind === "http" ? "always" : "online",
    // A new revision of the same user keeps the open page mounted, so nothing typed there is lost.
    placeholderData: (previous, last) =>
      last?.queryKey[2] === runtime.session?.userId ? previous : undefined,
    queryFn: async () => {
      if (runtime.session?.kind === "http") return runtime.session.principal;
      await runtime.ensure("users");
      return getProfile(runtime.store, runtime.session);
    },
  });
  useEffect(() => {
    if (
      session &&
      (account.error ||
        (session.kind !== "http" &&
          account.data &&
          "roleId" in account.data &&
          account.data.roleId !== session.roleId))
    )
      void logout();
  }, [account.error, account.data, session, logout]);
  const [collapsed, setCollapsed] = useState(false);
  const [responsiveRail, setResponsiveRail] = useState(false);
  useEffect(() => {
    // Keep the tooltip state in sync with the icon-only rail breakpoint in admin.css.
    const query = matchMedia("(min-width: 768px) and (max-width: 1023px)");
    const update = () => setResponsiveRail(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const sidebar = useSidebarResize(!collapsed);
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);
  const [systemDark, setSystemDark] = useState(false);
  // During redirects location changes before the previous outlet unmounts.
  const pathname = useRouterState({
    select: (s) => s.matches?.at(-1)?.pathname ?? s.location.pathname,
  });
  const eligible =
    !!runtime.http &&
    (can(session, "erp_customers", "view") ||
      can(session, "sales_items", "view") ||
      can(session, "stock", "view") ||
      can(session, "reports", "view") ||
      can(session, "imports", "reconcile") ||
      can(session, "erp_sales", "view"));
  const editingErp = useRouterState({
    select: (s) => {
      const route = s.matches?.at(-1)?.routeId;
      return (
        route === "/admin/erp/receipts" ||
        route === "/admin/erp/stock" ||
        route === "/admin/erp/sales-orders" ||
        route === "/admin/erp/customers/new" ||
        route === "/admin/erp/customers/$id/edit"
      );
    },
  });
  const probe = moduleEnabled("erp") && !!runtime.http && session?.kind === "http";
  const availability = useQuery<{ ready: boolean; cutover?: boolean }>({
    queryKey: [
      "bibi-admin",
      "erp-availability",
      session?.userId,
      session?.kind === "http" ? session.principal.revision : null,
    ],
    enabled: (q) => probe && allowRefresh(q.state.error),
    networkMode: "offlineFirst",
    queryFn: ({ signal, queryKey, client }) => {
      // Avoid an expired-token refresh while offline: failure would clear the session.
      if (
        editingErp &&
        !onlineManager.isOnline() &&
        client.getQueryData<{ ready: boolean }>(queryKey)?.ready
      )
        throw new Error("Offline");
      return runtime.http!.request<{ ready: boolean; cutover?: boolean }>(
        eligible ? "/api/erp/availability" : "/api/erp/availability?site=1",
        {
          signal,
          retryOnUnauthorized: false,
        },
      );
    },
    retry: false,
    gcTime: 0,
  });
  const ready = eligible && availability.isSuccess && availability.data.ready;
  const checking = probe && availability.isPending;
  const cutover =
    probe &&
    (availability.isError ||
      checking ||
      (availability.data?.cutover ?? availability.data?.ready) === true);
  const unavailable = pathname.startsWith("/admin/erp/") && !ready;
  const gateError = eligible && unavailable ? availability.error : null;
  // Only retain an already-authorized editor on transient revalidation errors.
  const salesUser =
    pathname === "/admin/erp/sales-orders" && can(session, "erp_sales", "view")
      ? session?.userId
      : undefined;
  const [authorizedSales, rememberSales] = useState<string>();
  const recheckingSales =
    !!salesUser &&
    authorizedSales === salesUser &&
    (checking || (!!gateError && allowRefresh(gateError)));
  useEffect(() => {
    if (!recheckingSales) rememberSales(ready ? salesUser : undefined);
  }, [ready, salesUser, recheckingSales]);
  const paused =
    recheckingSales ||
    !!(editingErp && gateError && availability.data?.ready && allowRefresh(gateError));
  const {
    groups: allowed,
    links,
    current,
    home,
  } = workspaceNavigation(session, pathname, role.data, ready, cutover);
  const business = current === "business";
  const canSearch =
    !business &&
    (["products", "bookstore", "sales", "content", "accounts"] as const).some((resource) =>
      can(session, resource, "view", role.data),
    );
  useEffect(() => {
    if (checking || gateError) return;
    if (
      session &&
      (unavailable ||
        ["/admin", "/admin/", "/admin/login", "/admin/login/"].includes(pathname) ||
        ((pathname.startsWith("/admin/erp/") || (cutover && replacementPath(pathname))) &&
          !canAccessAdminPath(session, pathname, role.data, ready, cutover)))
    ) {
      const target = ready && replacementPath(pathname);
      void navigate({
        to: (target && canAccessAdminPath(session, target, role.data, ready)
          ? target
          : home) as "/admin",
        replace: true,
      });
      return;
    }
    if (
      session?.kind === "http" &&
      !can(session, "dashboard", "view") &&
      ["/admin", "/admin/", "/admin/dashboard"].includes(pathname)
    )
      void navigate({ to: home as "/admin" });
  }, [
    session,
    pathname,
    navigate,
    home,
    role.data,
    checking,
    unavailable,
    gateError,
    ready,
    cutover,
  ]);
  const navGroups = useNavigationGroups(pathname);
  useEffect(() => {
    const q = matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(q.matches);
    const change = () => setSystemDark(q.matches);
    q.addEventListener("change", change);
    return () => q.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (canSearch && (e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setSearch((v) => !v);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [canSearch]);
  const dark = runtime.theme === "dark" || (runtime.theme === "system" && systemDark);
  const active = activeNavigationItem(allowed, pathname);
  const ownPreferences =
    (pathname.endsWith("/settings/profile") || pathname.endsWith("/settings/appearance")) &&
    !!session;
  const forbidden =
    !ownPreferences &&
    !canAccessAdminPath(runtime.session, pathname, role.data, ready || paused, cutover);
  if (pathname.replace(/\/$/, "") === "/admin/homepage/preview") return <Outlet />;
  const nav = (
    <>
      <Link to={home as "/admin"} className="a-wordmark">
        <b>{site.admin.title.charAt(0)}</b>
        <span>
          {site.admin.title}
          <small>KHÔNG GIAN QUẢN TRỊ</small>
        </span>
      </Link>
      {links.some((l) => l.id === "business") && (
        <div className="a-workspaces" role="group" aria-label="Không gian làm việc">
          {links.map((link) => {
            const Icon = link.id === "business" ? BriefcaseBusiness : Globe;
            const label = link.id === "business" ? "Kinh doanh (ERP)" : link.label;
            return (
              <Link
                key={link.id}
                to={link.path as "/admin"}
                className={current === link.id ? "selected" : ""}
                aria-label={label}
                title={label}
              >
                <Icon size={17} aria-hidden />
                {(!(collapsed || responsiveRail) || drawer) && <span>{label}</span>}
              </Link>
            );
          })}
        </div>
      )}
      <SidebarNavigation
        groups={allowed}
        pathname={pathname}
        {...navGroups}
        collapsed={(collapsed || responsiveRail) && !drawer}
      />
      <div className="a-sidebar-footer">
        {account.data && <AccountMenu user={account.data} compact={collapsed && !drawer} />}
      </div>
    </>
  );
  return (
    <AdminThemeContext.Provider value={dark}>
      <div className={`admin-root ${dark ? "dark" : ""}`}>
        <NoticeProvider>
          {runtime.sessionLoading ? (
            <Skeleton />
          ) : !runtime.session ? (
            <Login />
          ) : (
            <div
              className={`a-app ${collapsed ? "a-collapsed" : ""} ${sidebar.dragging ? "a-resizing" : ""}`}
              style={{ "--a-sidebar-width": `${sidebar.width}px` } as CSSProperties}
            >
              <div className="a-sidebar-frame">
                <aside id="admin-sidebar" className="a-sidebar">
                  {nav}
                </aside>
                {sidebar.separator}
              </div>
              <div className="a-workspace">
                <header className="a-topbar">
                  <Button
                    className="a-mobile-menu"
                    size="icon"
                    variant="ghost"
                    aria-label="Mở menu quản trị"
                    onClick={() => setDrawer(true)}
                  >
                    <Menu size={19} />
                  </Button>
                  <Button
                    className="a-desktop-collapse"
                    size="icon"
                    variant="ghost"
                    aria-label={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
                    onClick={() => setCollapsed((v) => !v)}
                  >
                    {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
                  </Button>
                  <div className="a-breadcrumb">
                    <span>{business ? "Kinh doanh" : "Quản trị"}</span>
                    <span>/</span>
                    <strong>{active?.label ?? site.admin.title}</strong>
                  </div>
                  <div className="a-top-actions">
                    {canSearch && (
                      <Button
                        variant="ghost"
                        className="a-search-trigger"
                        onClick={() => setSearch(true)}
                      >
                        <Search size={16} />
                        <span>Tìm kiếm</span>
                        <kbd>⌘ K</kbd>
                      </Button>
                    )}
                    {!business && can(runtime.session, "notifications", "view", role.data) && (
                      <HeaderNotifications />
                    )}
                    {can(session, "settings", "view", role.data) && (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Đổi giao diện sáng tối"
                        onClick={() => runtime.setTheme(dark ? "light" : "dark")}
                      >
                        {dark ? <Sun size={18} /> : <Moon size={18} />}
                      </Button>
                    )}
                    <div className="a-header-account">
                      {account.data && <AccountMenu user={account.data} compact />}
                    </div>
                  </div>
                </header>
                <main className="a-main">
                  {gateError && (
                    <ErrorState
                      error={lookupError(
                        gateError,
                        gateError instanceof AdminHttpError && gateError.status === 401
                          ? "Đăng nhập lại."
                          : allowRefresh(gateError)
                            ? "Không thể kiểm tra trạng thái Kinh doanh."
                            : "Không có quyền truy cập Kinh doanh.",
                      )}
                      onRetry={
                        allowRefresh(gateError) ? () => void availability.refetch() : undefined
                      }
                    />
                  )}
                  {gateError && !paused ? null : ["/admin", "/admin/"].includes(pathname) ||
                    (session?.kind !== "http" && role.isPending) ||
                    account.isPending ||
                    (unavailable && !paused) ? (
                    <Skeleton />
                  ) : forbidden ? (
                    <ErrorState
                      error={new Error("Vai trò hiện tại không có quyền truy cập module này.")}
                    />
                  ) : (
                    <BusinessCutover.Provider value={cutover}>
                      <CustomerEditorPaused.Provider value={paused}>
                        <Outlet />
                      </CustomerEditorPaused.Provider>
                    </BusinessCutover.Provider>
                  )}
                </main>
                <footer className="a-app-footer">
                  {site.name} <span>{business ? "Kinh doanh" : "Quản trị nội dung"}</span>
                </footer>
              </div>
              <Modal
                open={drawer}
                onOpenChange={setDrawer}
                title="Điều hướng"
                description="Chọn module quản trị"
              >
                <div className="a-drawer-nav">{nav}</div>
              </Modal>
              {search && canSearch && (
                <Suspense fallback={<Skeleton />}>
                  <GlobalSearch cutover={cutover} onClose={() => setSearch(false)} />
                </Suspense>
              )}
            </div>
          )}
        </NoticeProvider>
      </div>
    </AdminThemeContext.Provider>
  );
}
