import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/items")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/pages"), "Items"),
});
