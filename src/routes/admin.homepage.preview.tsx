import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/homepage/preview")({
  component: lazyRouteComponent(() => import("@/features/admin/content/homepage/preview-route")),
});
