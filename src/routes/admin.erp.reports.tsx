import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/reports")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/reports/reports"), "Reports"),
});
