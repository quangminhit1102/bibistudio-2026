import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/erp/customers/$id/edit")({
  component: lazyRouteComponent(
    () => import("@/features/admin/erp/customers/Editor"),
    "EditCustomer",
  ),
});
