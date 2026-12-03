import { QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { bootstrapLocale, createLocaleCache, type LocaleCache } from "./lib/i18n";
import { routeTree } from "./routeTree.gen";

export const getRouter = (
  options: { history?: RouterHistory; localeCache?: LocaleCache; initialI18n?: i18n } = {},
) => {
  const queryClient = new QueryClient();
  const localeCache = options.localeCache ?? createLocaleCache();

  const router = createRouter({
    routeTree,
    context: {
      queryClient,
      localeCache,
      initialI18n: options.initialI18n,
    },
    dehydrate: (): { locales: string[] } => ({
      locales: [
        ...new Set([
          ...router.state.matches.flatMap((match) => [
            match.context.locale,
            match.context.seoLocale,
            match.context.seoFallbackLocale,
          ]),
        ]),
      ].filter((locale): locale is string => typeof locale === "string"),
    }),
    hydrate: async (data?: { locales: string[] }) => {
      const locales = data?.locales ?? [
        bootstrapLocale(router.history.location.pathname, router.options.basepath),
      ];
      await Promise.all(locales.map((locale) => localeCache.get(locale)));
    },
    ...(options.history ? { history: options.history } : {}),
    basepath: import.meta.env.VITE_ROUTER_BASEPATH || "/",
    scrollRestoration: true,
    defaultViewTransition: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
