import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as messages from "@/lib/messages";
import { createLocaleCache, translatorFor } from "@/lib/i18n";
import { loadLocaleResources, site } from "@/platform/site";
import { getSeoSite, staticHead } from "@/lib/seo";
import { toPublicPost } from "@/lib/blog-content-adapter";

vi.mock("@/platform/site", async (original) => {
  const actual = await original<typeof import("@/platform/site")>();
  return {
    ...actual,
    site: { ...actual.site, locales: [...new Set([...actual.site.locales, "en"])] },
  };
});

it("exposes only pure interpolation, never an active translator or binder", () => {
  expect(Object.keys(messages).sort()).toEqual(["fill"]);
  expect(
    messages.fill("{x}/{x}/{zero}/{missing}/{html}", { x: "{zero}", zero: 0, html: "<b>&</b>" }),
  ).toBe("{zero}/{zero}/0/{missing}/<b>&</b>");
});

it("keeps interleaved SEO and adapter calls bound to their own explicit context", async () => {
  const base = await loadLocaleResources(site.defaultLocale);
  const cache = createLocaleCache(async (locale) => ({
    ...base,
    "about.title": locale === "en" ? "Independent English title" : base["about.title"],
    "nav.journal": locale === "en" ? "Independent journal" : base["nav.journal"],
  }));
  const [vi, en] = await Promise.all([cache.get(site.defaultLocale), cache.get("en")]);
  const contexts = [vi, en, vi].map((instance) => ({
    locale: instance.language,
    translate: translatorFor(instance),
    defaultTranslate: translatorFor(vi),
  }));
  const titles = contexts.map((ctx) => staticHead(ctx, "/about").meta[0].title);
  expect(titles).toEqual([base["about.title"], "Independent English title", base["about.title"]]);
  expect(getSeoSite(contexts[0]).staticPages["/about"].title).toBe(base["about.title"]);
  const post = {
    slug: "context-only",
    title: "Story",
    excerpt: null,
    category_name: null,
    author_name: null,
    publish_at: null,
    read_time: null,
    cover_url: null,
    seo_title: "",
    seo_description: "",
  };
  expect(toPublicPost(post, contexts[1].translate).category).toBe("Independent journal");
  expect(toPublicPost(post, contexts[0].translate).category).toBe(base["nav.journal"]);
});

it("forbids production imports of the removed mutable translation facade", () => {
  const violations: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (/\.tsx?$/.test(file) && !/\.test\./.test(file)) {
        const source = ts.createSourceFile(
          file,
          readFileSync(file, "utf8"),
          ts.ScriptTarget.Latest,
          true,
        );
        source.forEachChild((node) => {
          if (
            !ts.isImportDeclaration(node) ||
            !ts.isStringLiteral(node.moduleSpecifier) ||
            !/\/messages$/.test(node.moduleSpecifier.text)
          )
            return;
          const bindings = node.importClause?.namedBindings;
          if (bindings && ts.isNamedImports(bindings))
            for (const name of bindings.elements) {
              if (
                ["t", "bindCompatibilityTranslator"].includes((name.propertyName ?? name.name).text)
              )
                violations.push(file);
            }
        });
      }
    }
  };
  visit(resolve("src"));
  expect(violations).toEqual([]);
});

it("requires explicit contexts and translators at the TypeScript boundary", () => {
  const config = ts.readConfigFile(resolve("tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const filename = resolve("src/lib/__explicit-context-contract__.ts");
  const source = `
    import { getSeoSite, staticHead, typeHead, productHead, collectionHead, postHead, notFoundHead, type SeoContext } from './seo';
    import { toPublicPost } from './blog-content-adapter';
    declare const ctx: SeoContext;
    const defaultTranslator: SeoContext['translate'] = ctx.defaultTranslate;
    // @ts-expect-error a default SEO translator is mandatory
    const missingDefault: SeoContext = {locale: 'en', translate: ctx.translate};
    declare const product: Parameters<typeof productHead>[1];
    declare const post: Parameters<typeof postHead>[1];
    declare const api: Parameters<typeof toPublicPost>[0];
    getSeoSite(ctx); staticHead(ctx, '/'); typeHead(ctx, 'type', []);
    productHead(ctx, product, null); collectionHead(ctx, 'collection', []);
    postHead(ctx, post); notFoundHead(ctx); toPublicPost(api, ctx.translate);
    // @ts-expect-error context is mandatory
    getSeoSite();
    // @ts-expect-error a path is not a context
    staticHead('/');
    // @ts-expect-error no legacy implicit context
    typeHead('type', []);
    // @ts-expect-error no legacy implicit context
    productHead(product, null);
    // @ts-expect-error no legacy implicit context
    collectionHead('collection', []);
    // @ts-expect-error no legacy implicit context
    postHead(post);
    // @ts-expect-error context is mandatory
    notFoundHead();
    // @ts-expect-error translator is mandatory
    toPublicPost(api);
  `;
  const host = ts.createCompilerHost(parsed.options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
    file === filename
      ? ts.createSourceFile(file, source, languageVersion, true)
      : original(file, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([filename], parsed.options, host);
  const contract = program.getSourceFile(filename);
  expect(contract).toBeDefined();
  const diagnostics = ts.getPreEmitDiagnostics(program, contract);
  expect(
    diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
  ).toEqual([]);
}, 20000);
