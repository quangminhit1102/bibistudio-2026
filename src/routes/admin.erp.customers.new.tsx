import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/erp/customers/new")({
  component: lazyRouteComponent(
    () => import("@/features/admin/erp/customers/Editor"),
    "CustomerEditor",
  ),
});
