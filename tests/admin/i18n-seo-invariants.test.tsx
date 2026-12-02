import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSeoHead } from "../../backend/src/seo/model";
import { renderSeoShell } from "../../backend/src/seo/render";
import { toRouteHead } from "@/lib/seo";
import {
  assertViIdentity,
  approvedViHead,
  routeHeadHtml,
} from "../fixtures/i18n-seo/head-delta.mjs";
import { eligibilityCases, publicationCases } from "../fixtures/i18n-seo/policy";

const baselineText = readFileSync(resolve("tests/fixtures/i18n-seo/vi-baseline.json"), "utf8");
const baseline = JSON.parse(baselineText);
const home = baseline.cases.find((entry: { path: string }) => entry.path === "/");

describe("immutable PR2 Vietnamese SEO control", () => {
  it("retains the merged-main identity rather than a refreshed candidate snapshot", () => {
    expect(baseline.sourceSha).toBe("6cbe6179978f5fd6ae8996bdd0bb872cbdd807ee");
    expect(createHash("sha256").update(baselineText).digest("hex")).toBe(
      "e420e1cb3113967d5b8e7acb2aad67248c1f5ef3184a0999d73750244342b76c",
    );
    expect(home.response).toContain('property="og:locale" content="vi"');
    expect(baseline.provenance.viewports).toEqual([
      { width: 412, height: 823 },
      { width: 1440, height: 1000 },
    ]);
  });

  it.each(baseline.cases.filter((entry: { page: unknown }) => entry.page))(
    "checks current shared/client head rendering against $path",
    (entry) => {
      const actual = renderSeoShell(baseline.shell, buildSeoHead(baseline.site, entry.page));
      assertViIdentity(entry.response, actual, { alternates: entry.approvedAlternates });
      const expected = {
        meta: [{ title: entry.headModel.title }, ...entry.headModel.meta],
        links: [{ rel: "canonical", href: entry.headModel.canonical }],
        scripts: entry.headModel.jsonLd.map((value: object) => ({
          type: "application/ld+json",
          children: JSON.stringify(value)
            .replaceAll("<", "\\u003c")
            .replaceAll(">", "\\u003e")
            .replaceAll("&", "\\u0026")
            .replaceAll("\u2028", "\\u2028")
            .replaceAll("\u2029", "\\u2029"),
        })),
      };
      assertViIdentity(
        routeHeadHtml(expected),
        routeHeadHtml(toRouteHead(buildSeoHead(baseline.site, entry.page))),
        { alternates: entry.approvedAlternates },
      );
    },
  );

  it("accepts only the exact authorized locale/schema deltas and preserves existing language", () => {
    const approved = approvedViHead(home.response);
    assertViIdentity(home.response, approved);
    expect(approved).toContain('property="og:locale" content="vi_VN"');
    expect(approved).toContain('"inLanguage":"vi"');
    expect(() =>
      assertViIdentity(home.response, approved.replace('"inLanguage":"vi"', '"inLanguage":"en"')),
    ).toThrow();
  });

  it("retains every title attribute in the independent route-head serializer", () => {
    const head = { meta: [{ title: "Control" }], links: [], scripts: [] };
    const changed = { ...head, meta: [{ title: "Control", name: "EVIL" }] };
    expect(routeHeadHtml(changed)).not.toBe(routeHeadHtml(head));
    expect(() => assertViIdentity(routeHeadHtml(head), routeHeadHtml(changed))).toThrow();
  });

  it("appends a valid language property to an empty existing schema object", () => {
    const html =
      '<html><head><script type="application/ld+json">{}</script></head><body></body></html>';
    const approved = approvedViHead(html);
    expect(approved).toContain('{"inLanguage":"vi"}');
    assertViIdentity(html, approved);
  });

  it.each([
    (html: string) => html.replace(',"inLanguage":"vi"', ""),
    (html: string) => html.replace('"inLanguage":"vi"', '"inLanguage":"en"'),
  ])("never removes or changes an existing schema language field", (mutate) => {
    const changed = mutate(home.response);
    expect(changed).not.toBe(home.response);
    expect(() => assertViIdentity(home.response, changed)).toThrow();
  });

  it.each(["", "plain 404", "<!doctype html><html><head></head><body></body></html>"])(
    "checks empty/non-SEO controls without swallowing additions: %s",
    (html) => {
      assertViIdentity(html, html);
      expect(() => assertViIdentity(html, html + "EVIL")).toThrow();
    },
  );

  it.each([
    ["title", (html: string) => html.replace("<title", '<title data-evil="1"')],
    ["title text", (html: string) => html.replace(/(<title[^>]*>)/, "$1WRONG")],
    [
      "canonical",
      (html: string) => html.replace('rel="canonical"', 'rel="canonical" media="print"'),
    ],
    [
      "robots",
      (html: string) => html.replace("</head>", '<meta name="robots" content="noindex">\n</head>'),
    ],
    ["wrong OG locale", (html: string) => html.replace('content="vi"', 'content="en_US"')],
    ["schema value", (html: string) => html.replace('"@type":"Organization"', '"@type":"Evil"')],
    [
      "schema formatting",
      (html: string) => html.replace('"@type":"Organization"', '"@type": "Organization"'),
    ],
    [
      "extra schema node",
      (html: string) =>
        html.replace("</head>", '<script type="application/ld+json">{}</script></head>'),
    ],
    ["asset", (html: string) => html.replace('type="module"', 'type="module" data-evil="1"')],
    [
      "foreign script",
      (html: string) =>
        html.replace(/src="\/assets\/[^"]+\.js"/, 'src="https://foreign.test/b.js"'),
    ],
    ["favicon", (html: string) => html.replace("/favicon.svg", "/evil.svg")],
    ["body", (html: string) => html.replace('<div id="root">', '<div id="root" class="changed">')],
    [
      "parser repair",
      (html: string) => html.replace("</head>", "<p>EVIL</p><script>alert(1)</script></head>"),
    ],
    ["missing head node", (html: string) => html.replace(/<title[^>]*>[\s\S]*?<\/title>/, "")],
  ] as const)("rejects unrelated %s changes", (_name, mutate) => {
    const changed = mutate(home.response);
    expect(changed).not.toBe(home.response);
    expect(() => assertViIdentity(home.response, changed)).toThrow();
  });

  it("requires an explicit gated alternate cluster, never trusting candidate links", () => {
    const href = baseline.site.origin + "/";
    const alternates = [
      { hreflang: "vi", href },
      { hreflang: "en", href: baseline.site.origin + "/en" },
      { hreflang: "x-default", href },
    ];
    const links = alternates
      .map(
        ({ hreflang, href }) =>
          `<link data-seo="ssr" rel="alternate" hreflang="${hreflang}" href="${href}">\n`,
      )
      .join("");
    const candidate = home.response.replace("</head>", links + "</head>");
    assertViIdentity(home.response, candidate, { alternates });
    expect(() => assertViIdentity(home.response, candidate)).toThrow();
    for (const changed of [
      candidate.replace('hreflang="en"', 'hreflang="vi"'),
      candidate.replace('hreflang="en"', 'hreflang="en" media="print"'),
      candidate.replace('hreflang="en"', 'hreflang="en" hreflang="vi"'),
      candidate.replace(`href="${baseline.site.origin}/en"`, 'href="https://foreign.test/en"'),
      candidate.replace(
        `hreflang="x-default" href="${href}"`,
        `hreflang="x-default" href="${baseline.site.origin}/en"`,
      ),
      candidate.replace(links, links + links),
    ])
      expect(() => assertViIdentity(home.response, changed, { alternates })).toThrow();
  });

  it("pins raw eligibility separately from production publication", () => {
    expect(eligibilityCases.map((entry) => entry.id)).toContain("static-seo-without-body");
    expect(eligibilityCases.find((entry) => entry.id === "product-without-seo")?.eligible).toBe(
      true,
    );
    expect(eligibilityCases.find((entry) => entry.id === "product-short-only")?.eligible).toBe(
      false,
    );
    expect(publicationCases.find((entry) => entry.id === "production-ready")?.expected).toEqual({
      noindex: true,
      enHreflang: false,
      enSitemap: false,
    });
    for (const entry of publicationCases.filter((entry) => entry.isBlog)) {
      expect(entry.expected).toEqual({ noindex: true, enHreflang: false, enSitemap: false });
    }
  });
});
