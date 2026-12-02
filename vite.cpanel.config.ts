import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { existsSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, type ConfigEnv, type Plugin } from "vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { tanStackRouterCodeSplitter, tanstackRouterGenerator } from "@tanstack/router-plugin/vite";
import { siteHtmlPlugin } from "./scripts/site-html.mjs";
import { responsiveImagesPlugin } from "./scripts/responsive-images-plugin.mjs";

const emitCpanelIndex = (): Plugin => {
  let outputDir = "";
  return {
    name: "emit-cpanel-index",
    configResolved(config) {
      outputDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const source = join(outputDir, "cpanel.html");
      const target = join(outputDir, "index.html");

      if (existsSync(source)) {
        renameSync(source, target);
      }
    },
  };
};

export default defineConfig(({ mode }: ConfigEnv) => {
  const isTempUrl = mode === "cpanel-temp";
  const bodyRenderer = mode === "body-renderer";
  const basepath = isTempUrl ? "/~vhplasti" : "/";

  const siteDir = resolve(process.cwd(), process.env.SITE_DIR ?? "site");

  return {
    base: isTempUrl ? `${basepath}/` : "/",
    define: {
      "import.meta.env.VITE_BIBI_CSR": JSON.stringify("true"),
      "import.meta.env.VITE_ROUTER_BASEPATH": JSON.stringify(basepath),
    },
    resolve: {
      alias: {
        "@site": siteDir,
        ...(siteDir !== resolve(process.cwd(), "site") &&
        !existsSync(join(siteDir, "tsconfig.json"))
          ? { "@": resolve(process.cwd(), "src") }
          : {}),
      },
    },
    ...(bodyRenderer ? { ssr: { noExternal: true } } : {}),
    plugins: [
      responsiveImagesPlugin({ siteDir }),
      // Each route's component loads on demand; loaders and head stay in the entry chunk.
      tanstackRouterGenerator({ target: "react" }),
      tanStackRouterCodeSplitter({ target: "react", autoCodeSplitting: true }),
      react(),
      tailwindcss(),
      tsConfigPaths(),
      siteHtmlPlugin(siteDir),
      emitCpanelIndex(),
    ],
    build: {
      ...(bodyRenderer ? { ssr: "src/body-renderer.tsx", copyPublicDir: false } : {}),
      manifest: true,
      outDir: bodyRenderer ? "backend/dist/body-renderer" : "dist-cpanel",
      emptyOutDir: true,
      rollupOptions: {
        ...(bodyRenderer
          ? { output: { entryFileNames: "entry.mjs", chunkFileNames: "assets/[name]-[hash].mjs" } }
          : { input: "cpanel.html" }),
      },
    },
  };
});
