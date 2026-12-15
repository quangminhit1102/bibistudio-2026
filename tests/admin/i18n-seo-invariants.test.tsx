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
import { makeSeoSite } from "../../scripts/seo-site.mjs";
import { withoutPublication } from "../fixtures/i18n-translations/delta.mjs";
import { decideSeoLocale } from "../../backend/src/seo/locale-policy";
import { createElement, Fragment } from "react";
import { render } from "@testing-library/react";
import defaultSite from "../../site/site.config";
import { materializeSiteMessages } from "../../src/platform/site-contract";

const baselineText = readFileSync(resolve("tests/fixtures/i18n-seo/vi-baseline.json"), "utf8");
const baseline = JSON.parse(baselineText);
const providerAssets = {
  assetNames: JSON.parse(readFileSync(resolve("tests/fixtures/i18n-seo/vi-headers.json"), "utf8"))
    .assetNames,
  providerPreloads: true,
};
const oldProviderPreload = baseline.shell.match(
  /<link rel="modulepreload" crossorigin href="\/assets\/i18nInstance-[^"]+">/,
)[0];
const newProviderPreloads = ["i18next", "preload-helper", "site"]
  .map((name) => oldProviderPreload.replace(/i18nInstance-[^".]+/, `${name}-ABCDEFGH`))
  .join("\n    ");
const providerShell = baseline.shell.replace(oldProviderPreload, newProviderPreloads);
const home = baseline.cases.find((entry: { path: string }) => entry.path === "/");
const currentSite = makeSeoSite(
  defaultSite,
  materializeSiteMessages(
    JSON.parse(readFileSync(resolve("site/locales/vi.json"), "utf8")),
    defaultSite,
  ),
  baseline.site.imageOverrides,
);

describe("immutable PR2 Vietnamese SEO control", () => {
  it.each(["public-path", "locale-path"])(
    "accepts only the verified %s provider alias with exact preload slots",
    (name) => {
      const alias = providerShell.replace(
        "/assets/i18next-ABCDEFGH.js",
        `/assets/${name}-ABCDEFGH.js`,
      );
      assertViIdentity(baseline.shell, alias, providerAssets);
      for (const changed of [
        alias.replace(`${name}-ABCDEFGH`, "unrelated-ABCDEFGH"),
        alias.replace(`${name}-ABCDEFGH`, `${name}-short`),
        alias.replace(`crossorigin href="/assets/${name}`, `href="/assets/${name}`),
        alias.replace(`${name}-ABCDEFGH.js`, "site-ABCDEFGH.js"),
        alias.replace("preload-helper-ABCDEFGH.js", "i18next-ABCDEFGH.js"),
        alias.replace(
          newProviderPreloads.split("\n    ")[1],
          newProviderPreloads.split("\n    ")[1] +
            '\n    <link rel="modulepreload" crossorigin href="/assets/i18next-ABCDEFGH.js">',
        ),
      ])
        expect(() => assertViIdentity(baseline.shell, changed, providerAssets)).toThrow();
    },
  );
  it("accepts real React client-head serialization without relaxing server marker/newline rules", () => {
    const initialHead = document.head.innerHTML;
    const client = (published: boolean) => {
      const configured: Parameters<typeof buildSeoHead>[0] = {
        ...currentSite,
        foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
        localePublication: {
          indexableLocales: published ? ["vi", "en"] : ["vi"],
          readyStaticPaths: { en: ["/"] },
        },
      };
      const model = buildSeoHead(
        configured,
        home.page,
        decideSeoLocale(configured, home.page, "vi"),
      );
      return createElement(
        Fragment,
        null,
        ...toRouteHead(model).links.map((props, key) => createElement("link", { ...props, key })),
      );
    };
    const view = render(client(false));
    try {
      const original = `<head>${document.head.innerHTML}</head>`;
      view.rerender(client(true));
      const actual = `<head>${document.head.innerHTML}</head>`;
      expect(document.head.querySelectorAll('link[rel="alternate"]')).toHaveLength(3);
      expect(
        withoutPublication(actual, {
          origin: baseline.site.origin,
          path: "/",
          published: true,
          eligible: true,
        }),
      ).toBe(original);
      expect(() =>
        withoutPublication(actual.replace('rel="canonical"', 'data-seo="ssr" rel="canonical"'), {
          origin: baseline.site.origin,
          path: "/",
          published: true,
          eligible: true,
        }),
      ).toThrow(/placement\/bytes/);
    } finally {
      view.unmount();
      document.head.innerHTML = initialHead;
    }
  });
  it.each([false, true])(
    "composes the exact PR3 publication delta with the frozen PR2 validator: %s",
    (published) => {
      const configured: Parameters<typeof buildSeoHead>[0] = {
        ...currentSite,
        foundationLocales: { defaultLocale: "vi", locales: ["vi", "en"] },
        localePublication: {
          indexableLocales: published ? ["vi", "en"] : ["vi"],
          readyStaticPaths: { en: ["/"] },
        },
      };
      const model = buildSeoHead(
        configured,
        home.page,
        decideSeoLocale(configured, home.page, "vi"),
      );
      const response = renderSeoShell(baseline.shell, model);
      const normalized = withoutPublication(response, {
        origin: baseline.site.origin,
        path: "/",
        published,
        eligible: true,
      });
      assertViIdentity(home.response, normalized);
      expect(() =>
        withoutPublication(response, {
          origin: baseline.site.origin,
          path: "/",
          published: !published,
          eligible: true,
        }),
      ).toThrow();
    },
  );
  it("checks the current default site snapshot, not frozen site inputs", () => {
    expect(currentSite).toEqual({
      ...baseline.site,
      messages: {
        ...baseline.site.messages,
        "blog.inVietnamese": "Bằng tiếng Việt",
        "header.comingSoon": "Sắp ra mắt",
        "discovery.label": "Khám phá Việt Nam",
        "discovery.open": "Khám phá Việt Nam, mở trong tab mới",
      },
    });
  });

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
      const actual = renderSeoShell(baseline.shell, buildSeoHead(currentSite, entry.page));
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
        routeHeadHtml(toRouteHead(buildSeoHead(currentSite, entry.page))),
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

  it("rejects mixed VI/vi_VN and partially upgraded schema documents", () => {
    const before = home.response.replace(
      "</head>",
      '<meta property="og:locale" content="vi">\n</head>',
    );
    const approved = approvedViHead(before);
    assertViIdentity(before, approved);
    expect(() =>
      assertViIdentity(before, approved.replace('content="vi_VN"', 'content="vi"')),
    ).toThrow();
    const listing = baseline.cases.find((entry) => entry.path === "/products")!;
    expect(() =>
      assertViIdentity(
        listing.response,
        listing.response.replace('content="vi"', 'content="vi_VN"'),
      ),
    ).toThrow();
  });

  it("allows only known build asset hashes in their original head attributes", () => {
    const changed = home.response.replace("cpanel-CVUfcNh0.js", "cpanel-Ab-CDE12.js");
    const options = { assetNames: ["cpanel"] };
    assertViIdentity(home.response, changed, options);
    for (const html of [
      changed.replace('src="/assets/cpanel-', 'src="https://foreign.test/assets/cpanel-'),
      changed.replace("/favicon.svg", "/new.svg"),
      changed.replace('<div id="root">', '<div id="root" class="EVIL">'),
      changed.replace("cpanel-Ab-CDE12.js", "other-Ab-CDE12.js"),
    ])
      expect(() => assertViIdentity(home.response, html, options)).toThrow();
  });

  it("opts into exactly the approved provider-only preload graph without changing the frozen shell", () => {
    assertViIdentity(baseline.shell, baseline.shell, providerAssets);
    assertViIdentity(baseline.shell, providerShell, providerAssets);
    expect(() =>
      assertViIdentity(baseline.shell, providerShell, { assetNames: providerAssets.assetNames }),
    ).toThrow();
  });

  it.each([
    [
      "foreign named chunk",
      (html: string) => html.replace("/assets/site-", "https://foreign.test/assets/site-"),
    ],
    ["renamed named chunk", (html: string) => html.replace("/assets/site-", "/assets/other-")],
    ["malformed hash", (html: string) => html.replace("site-ABCDEFGH", "site-short")],
    [
      "extra attribute",
      (html: string) => html.replace('href="/assets/site-', 'data-evil="1" href="/assets/site-'),
    ],
    [
      "changed quote",
      (html: string) =>
        html.replace('href="/assets/site-ABCDEFGH.js"', "href='/assets/site-ABCDEFGH.js'"),
    ],
    [
      "removed named chunk",
      (html: string) => html.replace(/ {4}<link[^\n]+site-ABCDEFGH[^\n]+\n/, ""),
    ],
    [
      "duplicate named chunk",
      (html: string) =>
        html.replace(newProviderPreloads, newProviderPreloads + "\n    " + newProviderPreloads),
    ],
    [
      "reordered named chunks",
      (html: string) =>
        html.replace(
          newProviderPreloads,
          newProviderPreloads.split("\n    ").reverse().join("\n    "),
        ),
    ],
    [
      "interleaved markup",
      (html: string) =>
        html.replace(newProviderPreloads, newProviderPreloads.replace("\n", "<!--evil-->\n")),
    ],
    [
      "mixed old and new graph",
      (html: string) =>
        html.replace(newProviderPreloads, oldProviderPreload + "\n    " + newProviderPreloads),
    ],
    ["unrelated preload", (html: string) => html.replace("/assets/root-", "/assets/other-")],
    [
      "unrelated stylesheet",
      (html: string) => html.replace(/cpanel-[A-Za-z0-9_-]+\.css/, "other-ABCDEFGH.css"),
    ],
    [
      "unrelated entry",
      (html: string) => html.replace(/cpanel-[A-Za-z0-9_-]+\.js/, "other-ABCDEFGH.js"),
    ],
    ["missing entry", (html: string) => html.replace(/ {4}<script type="module"[^\n]+\n/, "")],
    [
      "extra asset",
      (html: string) =>
        html.replace(
          "</head>",
          '<link rel="modulepreload" crossorigin href="/assets/other-ABCDEFGH.js">\n</head>',
        ),
    ],
    ["changed body", (html: string) => html.replace('id="root"', 'id="evil"')],
  ])("rejects a %s with the provider preload exception enabled", (_name, mutate) => {
    expect(() => assertViIdentity(baseline.shell, mutate(providerShell), providerAssets)).toThrow();
  });

  it("retains every title attribute in the independent route-head serializer", () => {
    const head = { meta: [{ title: "Control" }], links: [], scripts: [] };
    const changed = { ...head, meta: [{ title: "Control", name: "EVIL" }] };
    expect(routeHeadHtml(changed)).not.toBe(routeHeadHtml(head));
    expect(() => assertViIdentity(routeHeadHtml(head), routeHeadHtml(changed))).toThrow();
  });

  it("does not add language to unknown or non-page schema objects", () => {
    const html =
      '<html><head><script type="application/ld+json">{}</script></head><body></body></html>';
    const approved = approvedViHead(html);
    expect(approved).toBe(html);
    assertViIdentity(html, approved);
    expect(() => assertViIdentity(html, html.replace("{}", '{"inLanguage":"vi"}'))).toThrow();
    const organization = html.replace("{}", '{"@type":"Organization"}');
    expect(approvedViHead(organization)).toBe(organization);
    expect(() =>
      assertViIdentity(
        organization,
        organization.replace('"Organization"', '"Organization","inLanguage":"vi"'),
      ),
    ).toThrow();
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
      candidate
        .replace(links, "")
        .replace('<meta charset="UTF-8" />', links + '<meta charset="UTF-8" />'),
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

  it.each(eligibilityCases)("pins raw eligibility: $id", (entry) => {
    const raw: Record<string, unknown> = entry.raw;
    const keys = entry.kind === "static" ? ["seoTitle", "seoDescription"] : ["name", "description"];
    expect(keys.every((key) => typeof raw[key] === "string" && raw[key].trim().length > 0)).toBe(
      entry.eligible,
    );
  });

  it.each(publicationCases)("pins shared publication: $id", (entry) => {
    const locales: readonly string[] = entry.indexableLocales;
    const publish =
      locales.includes("en") &&
      entry.eligible &&
      !entry.isBlog &&
      !("missing" in entry && entry.missing);
    expect(entry.expected).toEqual({ noindex: !publish, enHreflang: publish, enSitemap: publish });
  });
});
