import { i18nFor, translatorFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { withFoundationRouteNoindex, staticHead } from "@/lib/seo";
import ContactPage from "@/platform/pages/contact";

export const Route = createFileRoute("/{-$locale}/contact")({
  head: ({ match: { context } }) =>
    withFoundationRouteNoindex(
      staticHead("/contact", undefined, undefined, undefined, translatorFor(i18nFor(context))),
      context.locale,
    ),
  component: ContactPage,
});
