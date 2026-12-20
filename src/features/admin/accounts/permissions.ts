import type { Action, DemoSession, Resource, Role, EntityKey } from "../services/contracts";
import { ServiceError } from "../services/errors";
import type { AdminStore } from "../services/contracts";
import { resourceEnabled } from "../modules";
import { erpResources } from "../erp/module";
export async function authorizeOperation(
  store: AdminStore,
  session: DemoSession | null,
  resource: Resource,
  action: Action,
) {
  const generation = store.generation;
  const assertActive = () => {
    if (generation !== store.generation)
      throw new ServiceError("aborted", "Phiên đã thay đổi. Thao tác cũ đã bị hủy.");
  };
  if (session?.kind === "http") {
    requirePermission(session, resource, action);
    return assertActive;
  }
  const role = session ? await store.get("roles", session.roleId) : undefined;
  const user = session ? await store.get("users", session.userId) : undefined;
  assertActive();
  if (user && (!user.active || user.roleId !== session?.roleId))
    throw new ServiceError("forbidden", "Tài khoản đã thay đổi, hãy đăng nhập lại.");
  requirePermission(session, resource, action, role);
  return assertActive;
}
export const resources: Resource[] = [
  "dashboard",
  "analytics",
  "products",
  "bookstore",
  "sales",
  "content",
  "homepage",
  "hero",
  "accounts",
  "audit",
  "notifications",
  "settings",
  "components",
];
export const actions: Action[] = [
  "view",
  "create",
  "update",
  "design",
  "publish",
  "delete",
  "export",
  "settings",
];
const serverResource: Record<Resource, string> = {
  sales_items: "sales_items",
  erp_customers: "customers",
  pricing: "pricing",
  erp_sales: "sales",
  stock: "stock",
  reports: "reports",
  imports: "imports",
  catalogue_erp: "catalogue_erp",
  dashboard: "dashboard",
  analytics: "customer_access",
  products: "product",
  bookstore: "customer",
  sales: "sales_slip",
  content: "post",
  homepage: "homepage",
  hero: "hero",
  accounts: "account",
  audit: "audit",
  notifications: "notification",
  settings: "settings",
  components: "components",
};
export function canCode(session: DemoSession | null, code: string): boolean {
  return (
    session?.kind === "http" &&
    (session.principal.fullAccess || session.principal.permissions.includes(code))
  );
}
export const roleNames: Record<string, string> = {
  "super-admin": "Quản trị cao nhất",
  administrator: "Quản trị viên",
  manager: "Quản lý",
  editor: "Biên tập viên",
  viewer: "Người xem",
};
export function defaultPermissions(id: string): Role["permissions"] {
  if (id === "super-admin" || id === "administrator")
    return Object.fromEntries(resources.map((r) => [r, [...actions]]));
  if (id === "manager")
    return {
      dashboard: ["view"],
      analytics: ["view", "export"],
      products: [...actions],
      bookstore: [...actions],
      sales: [...actions],
      notifications: ["view", "update"],
      components: ["view"],
    };
  if (id === "editor")
    return {
      dashboard: ["view"],
      products: ["view"],
      content: [...actions],
      notifications: ["view", "update"],
      components: ["view"],
    };
  if (id === "viewer")
    return Object.fromEntries(
      [
        "dashboard",
        "analytics",
        "products",
        "bookstore",
        "sales",
        "content",
        "notifications",
        "components",
      ].map((r) => [r, ["view"]]),
    );
  return {};
}
export function can(
  session: DemoSession | null,
  resource: Resource,
  action: Action,
  role?: Role,
  enabled?: ReadonlySet<string>,
) {
  // A module the site has switched off is refused to every role.
  if (!resourceEnabled(resource, enabled)) return false;
  if (
    (resource === "catalogue_erp" || erpResources.some((item) => item === resource)) &&
    session?.kind !== "http"
  )
    return false;
  if (session?.kind === "http") {
    const prefix = serverResource[resource];
    const requiresView = resource === "erp_customers" && action !== "view" && action !== "import";
    if (requiresView && !canCode(session, `${prefix}.view`)) return false;
    return canCode(session, `${prefix}.${action}`);
  }
  return (
    !!session &&
    (role?.permissions ?? defaultPermissions(session.roleId))[resource]?.includes(action) === true
  );
}
export function requirePermission(
  session: DemoSession | null,
  resource: Resource,
  action: Action,
  role?: Role,
) {
  if (!can(session, resource, action, role))
    throw new ServiceError("forbidden", "Vai trò hiện tại không có quyền thực hiện thao tác này.");
}
export const resourceForEntity = (entity: EntityKey): Resource =>
  (
    ({
      customers: "bookstore",
      purchaseSlips: "sales",
      notificationReads: "notifications",
      products: "products",
      books: "bookstore",
      authors: "bookstore",
      publishers: "bookstore",
      categories: "products",
      productTypes: "products",
      roles: "accounts",
      users: "accounts",
      posts: "content",
      media: "content",
      orders: "sales",
      payments: "sales",
      stock: "products",
      visitors: "analytics",
      sessions: "analytics",
      audit: "audit",
      notifications: "notifications",
      settings: "settings",
    }) as const
  )[entity];
export const resourceLabels: Partial<Record<Resource, string>> = {
  sales_items: "SKU kinh doanh",
  erp_customers: "Khách hàng ERP",
  pricing: "Giá bán ERP",
  erp_sales: "Phiếu bán ERP",
  stock: "Kho ERP",
  reports: "Báo cáo ERP",
  imports: "Nhập dữ liệu ERP",
  catalogue_erp: "Đọc liên kết catalogue ERP",
  bookstore: "Khách mua hàng",
  sales: "Phiếu mua hàng",
  analytics: "Khách truy cập",
};
