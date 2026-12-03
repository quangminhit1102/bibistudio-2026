import { readFile } from "node:fs/promises";
import ts from "typescript";
import { join } from "node:path";
import { root } from "./runtime.mjs";

// The CommonJS backend's dependency-free model is needed before its dist exists.
export const { STATIC_SEO_KEYS, SEO_OG_LOCALES, seoOrigin, resolveShareImage } = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      ts.transpileModule(await readFile(join(root, "backend/src/seo/model.ts"), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    ).toString("base64")
);
