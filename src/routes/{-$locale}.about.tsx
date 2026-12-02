import { seoContextFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { staticHead } from "@/lib/seo";
import AboutPage from "@/platform/pages/about";

export const Route = createFileRoute("/{-$locale}/about")({
  head: ({ match: { context } }) => staticHead(seoContextFor(context), "/about"),
  component: AboutPage,
});
