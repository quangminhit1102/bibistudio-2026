import type { AdminModule } from "../modules";
import { Users, Package, Table2, ReceiptText } from "lucide-react";

export const erpActions = [
  "view",
  "create",
  "update",
  "deactivate",
  "activate",
  "delete",
  "restore",
  "confirm",
  "print",
  "clone",
  "vat_toggle",
  "price_override",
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
  items: [
    {
      group: "erp",
      label: "Khách hàng",
      path: "/admin/erp/customers",
      resource: "erp_customers",
      icon: Users,
    },
    {
      group: "erp",
      label: "Sản phẩm",
      path: "/admin/erp/items",
      resource: "sales_items",
      icon: Package,
    },
    {
      group: "erp",
      label: "Bảng giá",
      path: "/admin/erp/prices",
      resource: "pricing",
      icon: Table2,
      permissionCodes: ["pricing.view", "customers.view", "sales_items.view"],
    },
    {
      group: "erp",
      label: "Phiếu bán",
      path: "/admin/erp/sales-orders",
      resource: "erp_sales",
      icon: ReceiptText,
    },
  ],
};
