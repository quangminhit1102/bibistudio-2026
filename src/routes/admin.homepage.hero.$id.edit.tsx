import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
const Page = lazyRouteComponent(() => import("@/features/admin/content/homepage/slide-editor"));
export const Route = createFileRoute("/admin/homepage/hero/$id/edit")({ component: Editor });
function Editor() {
  const { id } = Route.useParams();
  return <Page id={id} />;
}
