// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { resolve } from "node:path";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { responsiveImagesPlugin } from "./scripts/responsive-images-plugin.mjs";
import { siteLocalesPlugin } from "./scripts/site-locales-plugin.mjs";

export default defineConfig({
  // `@site` is the active brand directory; CSS imports need the alias here, not only in tsconfig.
  vite: {
    plugins: [siteLocalesPlugin(), responsiveImagesPlugin()],
    resolve: { alias: { "@site": resolve(process.cwd(), process.env.SITE_DIR ?? "site") } },
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
