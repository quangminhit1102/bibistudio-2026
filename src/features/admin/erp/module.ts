import type { AdminModule } from "../modules";

export const erpActions = [
  "view",
  "update",
  "confirm",
  "edit",
  "hide",
  "unhide",
  "void",
  "history",
  "adjust",
  "override",
  "import",
  "preview",
  "map",
  "commit",
  "reconcile",
] as const;

export const erpResources = [
  "sales_items",
  "erp_customers",
  "pricing",
  "erp_sales",
  "stock",
  "reports",
  "imports",
] as const;

export const erpModule: AdminModule = {
  id: "erp",
  workspace: "business",
  resource: "sales_items",
  additionalResources: erpResources.slice(1),
  paths: ["/admin/erp"],
  browserOnly: false,
  items: [],
};
