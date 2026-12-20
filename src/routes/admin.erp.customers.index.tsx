import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/erp/customers/")({
  component: lazyRouteComponent(
    () => import("@/features/admin/erp/customers/List"),
    "CustomerList",
  ),
});
