import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/receipts")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/inventory"), "Receipts"),
});
