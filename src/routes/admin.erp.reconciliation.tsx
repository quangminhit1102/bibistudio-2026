import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/reconciliation")({
  component: lazyRouteComponent(
    () => import("@/features/admin/erp/reports/reconciliation"),
    "Reconciliation",
  ),
});
