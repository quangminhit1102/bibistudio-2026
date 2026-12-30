import { createFileRoute, redirect } from "@tanstack/react-router";
export const Route = createFileRoute("/admin/erp/trash")({
  beforeLoad() {
    throw redirect({ to: "/admin/erp/items", replace: true });
  },
});
