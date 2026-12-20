import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/stock")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/inventory"), "Stock"),
});
