import { parentPort, workerData } from "node:worker_threads";
import { StrictMode } from "react";
import {
  createRequestHandler,
  renderRouterToString,
  RouterServer,
} from "@tanstack/react-router/ssr/server";
import { getRouter } from "./router";
import { setInitialPublicReads } from "./lib/content-api";
import { loadTaxonomy } from "./lib/catalogue-taxonomy";
import { setInitialYear } from "./lib/current-year";

async function render() {
  setInitialYear(workerData.year);
  setInitialPublicReads(workerData.reads);
  await loadTaxonomy();
  const handler = createRequestHandler({
    request: new Request(new URL(workerData.path, "http://renderer.invalid")),
    createRouter: getRouter,
  });
  const response = await handler(({ router, responseHeaders }) => {
    if (router.state.matches.some((match) => match.status !== "success"))
      throw new Error("Body route did not resolve");
    return renderRouterToString({
      router,
      responseHeaders,
      children: (
        <StrictMode>
          <RouterServer router={router} />
        </StrictMode>
      ),
    });
  });
  if (response.status !== 200) throw new Error("Body route did not resolve");
  const html = (await response.text()).replace(/^<!DOCTYPE html>/i, "");
  if (!html.includes("<main")) throw new Error("Body route was suspended");
  parentPort!.postMessage(html);
}

render().catch((error) => {
  throw error;
});
