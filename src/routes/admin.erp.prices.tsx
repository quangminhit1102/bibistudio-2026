import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/prices")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/pages"), "Prices"),
});
