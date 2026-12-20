import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
import type { Tab } from "@/features/admin/erp/customers/api";

export const Route = createFileRoute("/admin/erp/customers/$id/")({
  validateSearch: ({ tab }: Record<string, unknown>): { tab?: Tab } =>
    tab === "prices" || tab === "orders" || tab === "history" ? { tab } : {},
  component: lazyRouteComponent(
    () => import("@/features/admin/erp/customers/Profile"),
    "CustomerProfile",
  ),
});
