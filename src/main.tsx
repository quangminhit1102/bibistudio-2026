import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { hydrate } from "@tanstack/react-router/ssr/client";

import { getRouter } from "./router";
import { removeServerSeoTags } from "./lib/seo-handoff";
import { setInitialPublicReads } from "./lib/content-api";
import { loadTaxonomy } from "./lib/catalogue-taxonomy";
import { setInitialYear } from "./lib/current-year";
import "./styles.css";

const router = getRouter();
const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element #root was not found");
}

const application = (
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
);

async function start() {
  const state = document.getElementById("body-snapshot");
  if (state && rootElement!.dataset.bodyPrerender === "1") {
    try {
      const snapshot = JSON.parse(state.textContent ?? "");
      if (snapshot.path !== location.pathname + location.search)
        throw new Error("Body URL changed");
      setInitialYear(snapshot.year);
      setInitialPublicReads(snapshot.reads);
      await loadTaxonomy();
      await hydrate(router);
      await router.load();
      window.$_TSR?.h();
    } catch (error) {
      console.warn("Body hydration unavailable; using CSR", error);
      rootElement!.replaceChildren();
      removeServerSeoTags(document);
      ReactDOM.createRoot(rootElement!).render(application);
      return;
    } finally {
      setInitialPublicReads();
    }
    removeServerSeoTags(document);
    ReactDOM.hydrateRoot(rootElement!, application, {
      onRecoverableError: (error, info) =>
        console.error("Body hydration recoverable error", error, info.componentStack),
      onCaughtError: (error, info) =>
        console.error("Body hydration caught error", error, info.componentStack),
      onUncaughtError: (error, info) =>
        console.error("Body hydration uncaught error", error, info.componentStack),
    });
  } else {
    removeServerSeoTags(document);
    ReactDOM.createRoot(rootElement!).render(application);
  }
}

void start();
