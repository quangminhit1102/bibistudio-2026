import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/trash")({
  component: lazyRouteComponent(() => import("@/features/admin/erp/Deletion"), "TrashPage"),
});
