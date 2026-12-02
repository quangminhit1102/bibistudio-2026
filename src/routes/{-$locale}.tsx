import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { I18nextProvider } from "react-i18next";
import { resolveLocale } from "@/lib/locale-path";
import { site } from "@/platform/site";

export const Route = createFileRoute("/{-$locale}")({
  beforeLoad: async ({ params, context }) => {
    const locale = resolveLocale(params.locale, site);
    if (locale === null) throw notFound();
    return { locale, i18n: await context.localeCache.get(locale) };
  },
  component: PublicLayout,
});

function PublicLayout() {
  const { i18n } = Route.useRouteContext();
  return (
    <I18nextProvider i18n={i18n}>
      <Outlet />
    </I18nextProvider>
  );
}
