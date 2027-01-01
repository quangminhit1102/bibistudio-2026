import type { DemoSession, Role } from "../services/contracts";
import { adminWorkspaces } from "../erp/workspaces";
import { can, canCode } from "../accounts/permissions";
import {
  disabledAdminPath,
  enabledModules,
  modulesOn,
  type NavigationGroupId,
  type NavigationItem,
} from "../modules";
export type { NavigationItem };
export type NavigationGroup = { id: string; label: string; items: NavigationItem[] };
const groups: { id: NavigationGroupId; label: string }[] = [
  { id: "overview", label: "Tổng quan" },
  { id: "products", label: "Quản lý sản phẩm" },
  { id: "business", label: "Kinh doanh" },
  { id: "erp", label: "Danh mục kinh doanh" },
  { id: "content", label: "Nội dung" },
  { id: "management", label: "Quản trị" },
];
/** The menu of the modules that are on; a group without items is left out. */
export function buildNavigation(enabled: ReadonlySet<string>): NavigationGroup[] {
  const items = modulesOn(enabled).flatMap((module) => module.items);
  return groups
    .map(({ id, label }) => ({
      id,
      label,
      items: items.filter((item) => item.group === id).map(({ group: _group, ...item }) => item),
    }))
    .filter((group) => group.items.length > 0);
}
export const navigation: NavigationGroup[] = buildNavigation(enabledModules);
export function filterNavigation(session: DemoSession | null, role?: Role): NavigationGroup[] {
  return navigation
    .map((g) => ({
      ...g,
      items: g.items.filter((i) => navigationItemAllowed(session, i, role)),
    }))
    .filter((g) => g.items.length > 0);
}
export function replacementPath(path: string) {
  if (/^\/admin\/customers(?:\/|$)/.test(path)) return "/admin/erp/customers";
  if (/^\/admin\/products\/inventory(?:\/|$)/.test(path)) return "/admin/erp/stock";
  if (/^\/admin\/sales\/reports(?:\/|$)/.test(path)) return "/admin/erp/reports";
  if (/^\/admin\/sales(?:\/|$)/.test(path)) return "/admin/erp/sales-orders";
}
export function workspaceNavigation(
  session: DemoSession | null,
  pathname: string,
  role?: Role,
  ready = true,
  cutover = ready && filterNavigation(session, role).some((g) => g.id === "erp"),
) {
  const all = filterNavigation(session, role);
  const menus = {
    website: all
      .filter((g) => g.id !== "erp")
      .map((g) =>
        cutover && session?.kind === "http"
          ? { ...g, items: g.items.filter((i) => !replacementPath(i.path)) }
          : g,
      )
      .filter((g) => g.items.length),
    business: ready ? all.filter((g) => g.id === "erp") : [],
  };
  const links = adminWorkspaces.flatMap((w) => {
    const path = menus[w.id][0]?.items[0]?.path;
    return path ? [{ ...w, path }] : [];
  });
  const requested = pathname.startsWith("/admin/erp/") ? "business" : "website";
  const current = links.find((w) => w.id === requested) ?? links[0];
  return {
    links,
    menus,
    groups: current ? menus[current.id] : [],
    current: current?.id,
    home: current?.path ?? "/admin/settings/profile",
  };
}
function navigationItemAllowed(
  session: DemoSession | null,
  item: NavigationItem,
  role?: Role,
): boolean {
  if (
    session?.kind === "http" &&
    item.path === "/admin/settings/general" &&
    !session.principal.fullAccess
  )
    return false;
  if (session?.kind === "http" && item.permissionCodes)
    return item.permissionCodes.every((code) => canCode(session, code));
  return (
    can(session, item.resource, "view", role) &&
    can(session, item.resource, item.action ?? "view", role)
  );
}
export const isCustomerId = (id: string) =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export function canAccessAdminPath(
  session: DemoSession | null,
  pathname: string,
  role?: Role,
  ready = true,
  cutover = ready && filterNavigation(session, role).some((g) => g.id === "erp"),
): boolean {
  if (["/admin", "/admin/"].includes(pathname)) return !!session;
  if (disabledAdminPath(pathname)) return false;
  if (cutover && session?.kind === "http" && replacementPath(pathname)) return false;
  if (pathname === "/admin/erp" || pathname.startsWith("/admin/erp/")) {
    if (!ready) return false;
    const path = pathname.replace(/\/$/, "");
    const customers = "/admin/erp/customers";
    if (path === customers + "/new") return can(session, "erp_customers", "create");
    if (
      path.startsWith(customers + "/") &&
      path.endsWith("/edit") &&
      isCustomerId(path.slice(customers.length + 1, -5))
    )
      return can(session, "erp_customers", "update");
    const profile =
      path.startsWith(customers + "/") && isCustomerId(path.slice(customers.length + 1));
    const destination = path === "/admin/erp/receipts" ? "/admin/erp/stock" : path;
    const item = navigation
      .find((g) => g.id === "erp")
      ?.items.find((i) => i.path === (profile ? customers : destination));
    return !!item && navigationItemAllowed(session, item, role);
  }
  const items = navigation.flatMap((group) => group.items);
  const direct = items
    .filter((item) => pathname === item.path || pathname.startsWith(item.path + "/"))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (direct) return navigationItemAllowed(session, direct, role);
  const module = pathname.split("/")[2];
  const fallback = items.find((item) => item.path.split("/")[2] === module);
  return !!fallback && can(session, fallback.resource, "view", role);
}
export function activeNavigationItem(
  groups: NavigationGroup[],
  pathname: string,
): NavigationItem | undefined {
  const match = pathname.match(/\/admin(?:\/|$)/);
  if (!match) return;
  const path = pathname.slice(match.index).replace(/\/$/, "");
  const items = groups.flatMap((g) => g.items);
  const exact = items.find((i) => i.path === path);
  if (exact) return exact;
  return items
    .map((item) => ({
      item,
      prefix: item.path === "/admin/products/list" ? "/admin/products" : item.path,
    }))
    .filter(({ prefix }) => path.startsWith(prefix + "/"))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0]?.item;
}
