import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import ts from "typescript";
import { isMain, root } from "./runtime.mjs";

const readinessUrl =
  "data:text/javascript;base64," +
  Buffer.from(
    ts.transpileModule(
      await readFile(
        new URL("../backend/src/seo/rich-content-readiness.ts", import.meta.url),
        "utf8",
      ),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText,
  ).toString("base64");
export const { validateEnglishContent, englishSourceSha } = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      ts
        .transpileModule(
          await readFile(
            new URL("../backend/src/content/english-data.ts", import.meta.url),
            "utf8",
          ),
          { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
        )
        .outputText.replace('from "../seo/rich-content-readiness"', `from "${readinessUrl}"`),
    ).toString("base64")
);

const purifierUrl =
  "data:text/javascript;base64," +
  Buffer.from(
    `
import createDOMPurify from ${JSON.stringify(import.meta.resolve("dompurify"))};
import { JSDOM } from ${JSON.stringify(import.meta.resolve("jsdom"))};
export default createDOMPurify(new JSDOM("").window);
`,
  ).toString("base64");
const richContent = ts
  .transpileModule(
    await readFile(
      new URL("../src/features/admin/content/rich-content.ts", import.meta.url),
      "utf8",
    ),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  )
  .outputText.replace('from "dompurify"', `from "${purifierUrl}"`)
  .replace('from "../../../../backend/src/seo/rich-content-readiness"', `from "${readinessUrl}"`);
const { readRichContent, writeRichContent } = await import(
  "data:text/javascript;base64," + Buffer.from(richContent).toString("base64")
);

export function validateEnglishContentAsset(value) {
  const data = validateEnglishContent(value);
  for (const post of data.posts) {
    const body = post.fields.contentEn;
    if (body && writeRichContent(readRichContent(body)) !== body)
      throw new Error(`English content body is not canonical sanitized html-v1: ${post.slug}`);
  }
  return data;
}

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
  validateEnglishContentAsset(data);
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
