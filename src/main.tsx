import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

import { getRouter } from "./router";
import { removeServerSeoTags, removeServerImagePreloads } from "./lib/seo-handoff";
import "./styles.css";

const router = getRouter();
const initialLocation = window.location.pathname + window.location.search;
router.subscribe("onBeforeLoad", ({ toLocation }) => {
  if (toLocation.href !== initialLocation) removeServerImagePreloads(document);
});
const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element #root was not found");
}

removeServerSeoTags(document);
ReactDOM.createRoot(rootElement).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
