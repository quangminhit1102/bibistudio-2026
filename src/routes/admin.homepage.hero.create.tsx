import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
import { RouteLeaf } from "@/lib/route-leaf";
const Page = lazyRouteComponent(() => import("@/features/admin/content/homepage/slide-editor"));
export const Route = createFileRoute("/admin/homepage/hero/create")({
  component: () => <RouteLeaf routeId={Route.id} page={Page} />,
});
