import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { LocaleStartup } from "./components/locale-startup";

import { createLocaleCache, bootstrapLocale, translatorFor } from "./lib/i18n";
import { bindCompatibilityTranslator } from "./lib/messages";
import { removeServerSeoTags } from "./lib/seo-handoff";
import "./styles.css";

const localeCache = createLocaleCache();
async function initialize(isCurrent: () => boolean) {
  const initialI18n = await localeCache.get(
    bootstrapLocale(window.location.pathname, import.meta.env.VITE_ROUTER_BASEPATH || "/"),
  );
  if (!isCurrent()) return null;
  bindCompatibilityTranslator(translatorFor(initialI18n));
  const { getRouter } = await import("./router");
  if (!isCurrent()) return null;
  const router = getRouter({ localeCache, initialI18n });
  removeServerSeoTags(document);
  return <RouterProvider router={router} />;
}
const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element #root was not found");
}

ReactDOM.createRoot(rootElement).render(
  <StrictMode>
    <LocaleStartup initialize={initialize} />
  </StrictMode>,
);
