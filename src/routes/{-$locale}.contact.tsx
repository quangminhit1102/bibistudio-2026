import { translatorFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { staticHead } from "@/lib/seo";
import ContactPage from "@/platform/pages/contact";

export const Route = createFileRoute("/{-$locale}/contact")({
  head: ({ match: { context } }) =>
    staticHead("/contact", undefined, undefined, undefined, translatorFor(context.i18n)),
  component: ContactPage,
});
