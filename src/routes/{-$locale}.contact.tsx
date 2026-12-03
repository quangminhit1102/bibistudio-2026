import { seoContextFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { staticHead } from "@/lib/seo";
import ContactPage from "@/platform/pages/contact";

export const Route = createFileRoute("/{-$locale}/contact")({
  head: ({ match: { context } }) => staticHead(seoContextFor(context), "/contact"),
  component: ContactPage,
});
