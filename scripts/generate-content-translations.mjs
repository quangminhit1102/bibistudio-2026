import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import ts from "typescript";
import { isMain, root } from "./runtime.mjs";

export const { validateEnglishContent, englishSourceSha } = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      ts.transpileModule(
        await readFile(new URL("../backend/src/content/english-data.ts", import.meta.url), "utf8"),
        { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
      ).outputText,
    ).toString("base64")
);

export async function writeEnglishContent(
  directory = root,
  siteDir = process.env.SITE_DIR ?? "site",
) {
  let data = { schema: 1, products: [], posts: [], categories: [] };
  try {
    data = JSON.parse(
      await readFile(resolve(directory, siteDir, "content-translations.en.json"), "utf8"),
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  validateEnglishContent(data);
  const ordered = { schema: 1 };
  for (const group of ["products", "posts", "categories"])
    ordered[group] = [...data[group]].sort((a, b) =>
      a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0,
    );
  await mkdir(join(directory, "backend"), { recursive: true });
  await writeFile(
    join(directory, "backend/content-translations.en.json"),
    JSON.stringify(ordered, null, 2) + "\n",
  );
}

if (isMain(import.meta.url)) {
  await writeEnglishContent();
  console.log("ENGLISH_CONTENT_GENERATED");
}
