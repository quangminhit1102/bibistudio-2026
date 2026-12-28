import { expect, test } from "vitest";
import { site } from "@/platform/site";
import blankSite from "../fixtures/site-blank/site.config";
import { erpModule } from "../../src/features/admin/erp/module";
import {
  adminWorkspaces,
  workspaceForModule,
  workspacesForSession,
} from "../../src/features/admin/erp/workspaces";
import { moduleEnabled, moduleForAdminPath } from "../../src/features/admin/modules";
import {
  can,
  defaultPermissions,
  resources,
  actions,
} from "../../src/features/admin/accounts/permissions";
import { canAccessAdminPath, workspaceNavigation } from "../../src/features/admin/shell/navigation";
import type { DemoSession } from "../../src/features/admin/services/contracts";

const enabled = new Set(blankSite.admin.modules);
const disabled = new Set(blankSite.admin.modules.filter((id) => id !== "erp"));
const session = (permissions: string[]) =>
  ({
    kind: "http",
    userId: "erp-only",
    principal: { id: "erp-only", fullAccess: false, permissions },
  }) as DemoSession;

test("ERP grants use exact server codes without adding browser-only permission controls", () => {
  expect(resources).not.toContain("imports");
  expect(actions).not.toContain("commit");
  for (const [resource, action, code] of [
    ["sales_items", "import", "sales_items.import"],
    ["erp_customers", "import", "customers.import"],
    ["erp_sales", "history", "sales.history"],
    ["stock", "override", "stock.override"],
    ["pricing", "update", "pricing.update"],
    ["reports", "view", "reports.view"],
    ["imports", "reconcile", "imports.reconcile"],
    ["catalogue_erp", "read", "catalogue_erp.read"],
  ] as const) {
    expect(can(session([code]), resource, action, undefined, enabled)).toBe(true);
    expect(can(session([]), resource, action, undefined, enabled)).toBe(false);
  }
});

test("customer grants do not inherit Website or import privileges", () => {
  expect(can(session(["customer.update", "customers.import"]), "erp_customers", "update")).toBe(
    false,
  );
  expect(resources).not.toContain("erp_customers");
  for (const role of ["super-admin", "administrator", "manager", "editor", "viewer"])
    expect(defaultPermissions(role).erp_customers).toBeUndefined();
  for (const action of [
    "create",
    "update",
    "deactivate",
    "activate",
    "delete",
    "restore",
    "history",
  ] as const) {
    const grant = `customers.${action}`;
    const granted = session(["customers.view", grant]);
    expect(can(granted, "erp_customers", action, undefined, enabled)).toBe(true);
    expect(can(granted, "erp_customers", action, undefined, disabled)).toBe(false);
    expect(can(session([grant]), "erp_customers", action, undefined, enabled)).toBe(false);
    const revoked = session(["customers.view", "customers.import", `customer.${action}`]);
    expect(can(revoked, "erp_customers", action, undefined, enabled)).toBe(false);
  }
});

test("ERP foundation belongs only to Kinh doanh and grants no Website administration", () => {
  expect(adminWorkspaces).toEqual([
    { id: "website", label: "Website" },
    { id: "business", label: "Kinh doanh" },
  ]);
  expect(erpModule).toMatchObject({
    id: "erp",
    workspace: "business",
    browserOnly: false,
    paths: ["/admin/erp"],
    items: [
      { path: "/admin/erp/customers" },
      { path: "/admin/erp/items" },
      { path: "/admin/erp/prices" },
      { path: "/admin/erp/sales-orders" },
      { path: "/admin/erp/stock" },
      { path: "/admin/erp/reports" },
      { path: "/admin/erp/trash" },
    ],
  });
  for (const id of ["accounts", "audit", "settings", "content", "products", "sales", "customers"])
    expect(workspaceForModule(id)).toBe("website");
  expect(workspaceForModule("erp")).toBe("business");
  expect(moduleEnabled("erp")).toBe(site.admin.modules.includes("erp"));
  expect(moduleEnabled("erp", enabled)).toBe(true);
  expect(moduleEnabled("erp", disabled)).toBe(false);
  const erpOnly = session([
    "sales_items.view",
    "sales.confirm",
    "customers.view",
    "imports.commit",
  ]);
  expect(workspacesForSession(erpOnly, undefined, enabled).map((w) => w.id)).toEqual(["business"]);
  expect(workspacesForSession(erpOnly, undefined, disabled)).toEqual([]);
  expect(can(erpOnly, "accounts", "update", undefined, enabled)).toBe(false);
  expect(can(erpOnly, "erp_sales", "confirm", undefined, enabled)).toBe(true);
  expect(can(erpOnly, "erp_customers", "view", undefined, enabled)).toBe(true);
  expect(can(erpOnly, "bookstore", "view", undefined, enabled)).toBe(false);
  expect(can(erpOnly, "imports", "commit", undefined, disabled)).toBe(false);
  expect(moduleForAdminPath("/admin/erp/sales")).toBe("erp");
  expect(canAccessAdminPath(erpOnly, "/admin/erp")).toBe(false);
  expect(Object.keys(import.meta.glob("../../src/routes/admin*erp*.tsx")).sort()).toEqual([
    "../../src/routes/admin.erp.customers.$id.edit.tsx",
    "../../src/routes/admin.erp.customers.$id.index.tsx",
    "../../src/routes/admin.erp.customers.$id.tsx",
    "../../src/routes/admin.erp.customers.index.tsx",
    "../../src/routes/admin.erp.customers.new.tsx",
    "../../src/routes/admin.erp.customers.tsx",
    "../../src/routes/admin.erp.items.tsx",
    "../../src/routes/admin.erp.prices.tsx",
    "../../src/routes/admin.erp.receipts.tsx",
    "../../src/routes/admin.erp.reports.tsx",
    "../../src/routes/admin.erp.sales-orders.tsx",
    "../../src/routes/admin.erp.stock.tsx",
    "../../src/routes/admin.erp.trash.tsx",
  ]);
});

test("sidebar routes only to granted workspace pages, including after revocation", () => {
  if (!moduleEnabled("erp")) return;
  const customer = session(["customers.view"]);
  const erp = workspaceNavigation(customer, "/admin");
  expect(workspaceNavigation(customer, "/admin/erp/customers", undefined, false).links).toEqual([]);
  expect(erp.links.map((l) => l.id)).toEqual(["business"]);
  expect(erp.home).toBe("/admin/erp/customers");
  expect(canAccessAdminPath(customer, "/admin/erp/customers")).toBe(true);
  expect(canAccessAdminPath(customer, "/admin/erp/customers/", undefined, false)).toBe(false);
  expect(canAccessAdminPath(session(["customer.view"]), "/admin/erp/customers")).toBe(false);
  expect(canAccessAdminPath(customer, "/admin/erp/items")).toBe(false);
  expect(canAccessAdminPath(customer, "/admin/erp/prices")).toBe(false);
  const both = workspaceNavigation(
    session(["customers.view", "post.view"]),
    "/admin/erp/customers",
  );
  expect(both.links.map((l) => l.id)).toEqual(["website", "business"]);
  expect(both.groups.flatMap((g) => g.items.map((i) => i.path))).toEqual(["/admin/erp/customers"]);
  expect(
    workspaceNavigation(session(["post.view"]), "/admin/erp/customers").links.map((l) => l.id),
  ).toEqual(["website"]);
});

test("legacy grants do not imply ERP imports", () => {
  const legacy = session([
    "sales_slip.view",
    "sales_slip.update",
    "customer.view",
    "product.export",
  ]);
  expect(can(legacy, "sales", "view", undefined, enabled)).toBe(true);
  expect(can(legacy, "bookstore", "view", undefined, enabled)).toBe(true);
  expect(can(legacy, "erp_sales", "view", undefined, enabled)).toBe(false);
  expect(can(legacy, "imports", "commit", undefined, enabled)).toBe(false);
  expect(workspacesForSession(legacy, undefined, enabled).map((w) => w.id)).toEqual(["website"]);
  expect(workspacesForSession(session(["role.view"]), undefined, enabled).map((w) => w.id)).toEqual(
    ["website"],
  );
  expect(
    workspacesForSession(session(["catalogue_erp.read"]), undefined, enabled).map((w) => w.id),
  ).not.toContain("business");
  expect(workspacesForSession(null, undefined, enabled)).toEqual([]);
  expect(workspacesForSession(session([]), undefined, enabled)).toEqual([]);
  for (const role of ["manager", "editor", "viewer", "administrator"]) {
    expect(defaultPermissions(role).imports).toBeUndefined();
    expect(can({ userId: "demo", roleId: role }, "imports", "commit", undefined, enabled)).toBe(
      false,
    );
  }
});
test("sales-only navigation is available without pricing, customers or stock", () => {
  if (!moduleEnabled("erp")) return;
  const path = "/admin/erp/sales-orders",
    seller = session(["sales.view"]);
  expect(workspaceNavigation(seller, path).links).toEqual([
    { id: "business", label: "Kinh doanh", path },
  ]);
  expect(canAccessAdminPath(seller, path)).toBe(true);
  expect(canAccessAdminPath(seller, path, undefined, false)).toBe(false);
  expect(canAccessAdminPath(session(["sales_slip.view"]), path)).toBe(false);
});
test("business workspace has seven destinations and no reconciliation UI", () => {
  expect(erpModule.items.map((i) => i.label)).toEqual([
    "Khách hàng",
    "Sản phẩm",
    "Bảng giá",
    "Phiếu mua hàng",
    "Tồn kho",
    "Báo cáo kinh doanh",
    "Thùng rác",
  ]);
  const restricted=session(["sales_items.view","customers.view"]);
  expect(canAccessAdminPath(restricted,"/admin/erp/trash")).toBe(false);
  expect(workspaceNavigation(restricted,"/admin/erp/items",undefined,true).groups.flatMap(g=>g.items.map(i=>i.path))).not.toContain("/admin/erp/trash");
  if (!moduleEnabled("erp")) return;
  const actor = session(["reports.view", "imports.reconcile", "stock.view"]);
  expect(canAccessAdminPath(actor, "/admin/erp/reconciliation")).toBe(false);
  expect(canAccessAdminPath(actor, "/admin/erp/reports")).toBe(true);
  expect(canAccessAdminPath(actor, "/admin/erp/receipts")).toBe(true);
  expect(canAccessAdminPath(session(["reports.view"]), "/admin/erp/receipts")).toBe(false);
  expect(workspaceNavigation(session(["imports.reconcile"]), "/admin").links).toEqual([]);
});
test("ready ERP replaces Website business links and direct addresses, R0 keeps its own", () => {
  const dual = session(["product.view", "customer.view", "sales_slip.view", "customers.view"]);
  const paths = (ready: boolean) =>
    workspaceNavigation(dual, "/admin", undefined, ready).groups.flatMap((g) =>
      g.items.map((i) => i.path),
    );
  expect(paths(false)).toContain("/admin/customers");
  for (const path of [
    "/admin/products/inventory",
    "/admin/customers",
    "/admin/sales/slips",
    "/admin/sales/reports",
  ]) {
    expect(paths(true)).not.toContain(path);
    expect(canAccessAdminPath(dual, path, undefined, true)).toBe(false);
  }
  expect(canAccessAdminPath(dual, "/admin/customers", undefined, false)).toBe(true);
});
test("Website-only roles lose legacy business paths after site cutover, without ERP access", () => {
  const web = session(["customer.view", "sales_slip.view", "product.view"]);
  expect(canAccessAdminPath(web, "/admin/customers", undefined, false, true)).toBe(false);
  expect(canAccessAdminPath(web, "/admin/erp/customers", undefined, false, true)).toBe(false);
  expect(
    workspaceNavigation(web, "/admin", undefined, false, true).groups.flatMap((g) =>
      g.items.map((i) => i.path),
    ),
  ).not.toContain("/admin/customers");
});
