import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/sales-orders")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/sales"), "Sales"),
});
