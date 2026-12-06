import { expect, it, vi } from "vitest";
import DOMPurify from "dompurify";
import { readRichContent } from "@/features/admin/content/rich-content";

it("sanitizes 512 KiB unclosed HTML openers without the readiness backtracking pathology", () => {
  readRichContent(JSON.stringify({ format: "html-v1", html: "<p>Warm parser</p>" }));
  for (const prefix of ["<script", "<svg", "<div", '<div title="']) {
    const html = prefix.repeat(Math.ceil(524288 / prefix.length)).slice(0, 524288);
    const raw = JSON.stringify({ format: "html-v1", html });
    const start = performance.now();
    expect(readRichContent(raw)).toContain("&lt;");
    expect(performance.now() - start, prefix).toBeLessThan(1000);
  }
});

it("never gives excessive tag count or nesting to the browser parser", () => {
  const parser = vi.spyOn(DOMPurify, "sanitize").mockImplementation(() => {
    throw new Error("Unsafe parser reached");
  });
  try {
    for (const html of [
      "<b>".repeat(174762),
      "<table><tr><td>".repeat(37449),
      "<p>Text</p>".repeat(1500),
      "<b/>".repeat(100),
      "<b></i>".repeat(100),
    ]) {
      expect(readRichContent(JSON.stringify({ format: "html-v1", html }))).toContain("&lt;");
    }
    expect(parser).not.toHaveBeenCalled();
  } finally {
    parser.mockRestore();
  }
});
