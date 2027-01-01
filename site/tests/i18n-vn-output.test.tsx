import type { ReactNode } from "react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadLocaleResources } from "@/platform/site";
import type { Messages } from "@/platform/site-contract";
import { getAllProducts } from "@/data/catalogue";
import HomePage from "@/platform/pages/home";
import AboutPage from "@/platform/pages/about";
import ContactPage from "@/platform/pages/contact";
import { I18nextProvider } from "react-i18next";
import { createLocaleCache } from "@/lib/i18n";
import { approvedHomeOutput } from "./hero-controls-output";
import { renderVietnameseBaseline } from "./render-vn-baseline";

const instance = await createLocaleCache().get("vi");

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => null,
  Link: ({
    to,
    params,
    children,
    activeOptions: _options,
    activeProps: _active,
    ...props
  }: {
    to: string;
    params?: { slug?: string; locale?: string };
    children: ReactNode;
    activeOptions?: unknown;
    activeProps?: unknown;
  }) => (
    <a
      {...props}
      href={(to.replace("/{-$locale}", params?.locale ? `/${params.locale}` : "") || "/").replace(
        "$slug",
        params?.slug ?? "",
      )}
    >
      {children}
    </a>
  ),
}));

function pageRecord(element: ReactNode) {
  const template = document.createElement("template");
  const markup = renderVietnameseBaseline(
    <I18nextProvider i18n={instance}>{element}</I18nextProvider>,
  );
  template.innerHTML = markup;
  const root = template.content;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: string[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode.textContent ?? "");
  return {
    markupSha256: createHash("sha256").update(markup).digest("hex"),
    textNodes,
    headings: [...root.querySelectorAll("h1,h2,h3")].map((node) => node.outerHTML),
    links: [...root.querySelectorAll("a")].map((node) => ({
      href: node.getAttribute("href"),
      text: node.textContent,
    })),
    images: [...root.querySelectorAll("img,iframe")].map((node) => ({
      tag: node.tagName,
      src: node.getAttribute("src"),
      alt: node.getAttribute("alt"),
      title: node.getAttribute("title"),
      loading: node.getAttribute("loading"),
    })),
  };
}

function outputRecord(dictionary: Messages) {
  const frozen = JSON.parse(readFileSync(resolve("site/tests/fixtures/vn-output.json"), "utf8"));
  return {
    messages: Object.fromEntries(
      Object.entries(dictionary).filter(([key]) => Object.hasOwn(frozen.messages, key)),
    ),
    pages: {
      home: pageRecord(<HomePage products={getAllProducts()} />),
      about: pageRecord(<AboutPage />),
      contact: pageRecord(<ContactPage />),
    },
  };
}

describe("frozen Vietnamese public output (main f629bf6)", () => {
  it("retains all 149 messages and page text-node/heading/link/image boundaries", async () => {
    const messages = await loadLocaleResources("vi");
    const expected = JSON.parse(
      readFileSync(resolve("site/tests/fixtures/vn-output.json"), "utf8"),
    );
    expected.pages.home = approvedHomeOutput(expected.pages.home);
    expect(outputRecord(messages)).toEqual(expected);
  });
  it("permits newly extracted keys without rewriting the frozen old-key baseline", async () => {
    const messages = await loadLocaleResources("vi");
    const expanded = { ...messages, "future.pageKey": "Newly extracted copy" };
    const expected = JSON.parse(
      readFileSync(resolve("site/tests/fixtures/vn-output.json"), "utf8"),
    );
    expected.pages.home = approvedHomeOutput(expected.pages.home);
    expect(outputRecord(expanded)).toEqual(expected);
  });
});
