import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/homepage/hero/layout")({
  component: lazyRouteComponent(() => import("@/features/admin/content/homepage/layout-settings")),
});
