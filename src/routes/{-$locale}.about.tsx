import { i18nFor, translatorFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { withFoundationRouteNoindex, staticHead } from "@/lib/seo";
import AboutPage from "@/platform/pages/about";

export const Route = createFileRoute("/{-$locale}/about")({
  head: ({ match: { context } }) =>
    withFoundationRouteNoindex(
      staticHead("/about", undefined, undefined, undefined, translatorFor(i18nFor(context))),
      context.locale,
    ),
  component: AboutPage,
});
