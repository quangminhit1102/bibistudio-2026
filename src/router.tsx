import { QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";
import type { i18n } from "i18next";
import { createLocaleCache, type LocaleCache } from "./lib/i18n";
import { routeTree } from "./routeTree.gen";

export const getRouter = (
  options: { history?: RouterHistory; localeCache?: LocaleCache; initialI18n?: i18n } = {},
) => {
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    context: {
      queryClient,
      localeCache: options.localeCache ?? createLocaleCache(),
      initialI18n: options.initialI18n,
    },
    ...(options.history ? { history: options.history } : {}),
    basepath: import.meta.env.VITE_ROUTER_BASEPATH || "/",
    scrollRestoration: true,
    defaultViewTransition: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
