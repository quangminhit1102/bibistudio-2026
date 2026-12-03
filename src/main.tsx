import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { LocaleStartup } from "./components/locale-startup";

import { createLocaleCache, bootstrapLocale } from "./lib/i18n";
import { prepareLocaleVisit } from "./lib/first-visit-locale";
import { site, localePublication } from "./platform/site";
import "./styles.css";

const localeCache = createLocaleCache();
async function initialize(isCurrent: () => boolean) {
  const [initialI18n, { getRouter }] = await Promise.all([
    localeCache.get(
      bootstrapLocale(window.location.pathname, import.meta.env.VITE_ROUTER_BASEPATH || "/"),
    ),
    import("./router"),
  ]);
  if (!isCurrent()) return null;
  const router = getRouter({ localeCache, initialI18n });
  return <RouterProvider router={router} />;
}
const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element #root was not found");
}

async function start() {
  const redirected = await prepareLocaleVisit(site, {
    path: window.location.pathname + window.location.search + window.location.hash,
    languages: navigator.languages,
    userAgent: navigator.userAgent,
    webdriver: navigator.webdriver,
    basepath: import.meta.env.VITE_ROUTER_BASEPATH || "/",
    publication: localePublication,
    counterpart: async (path, locale) => {
      const { resolveLocaleCounterpart } = await import("./lib/locale-counterpart");
      return resolveLocaleCounterpart(path, locale, localePublication);
    },
    replace: (path) => window.location.replace(path),
  });
  if (redirected) return;
  ReactDOM.createRoot(rootElement!).render(
    <StrictMode>
      <LocaleStartup initialize={initialize} />
    </StrictMode>,
  );
}
void start();
