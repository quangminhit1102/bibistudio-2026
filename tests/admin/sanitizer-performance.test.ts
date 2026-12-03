import { expect, it } from "vitest";
import { readRichContent } from "@/features/admin/content/rich-content";

it("sanitizes 512 KiB unclosed HTML openers without the readiness backtracking pathology", () => {
  readRichContent(JSON.stringify({ format: "html-v1", html: "<p>Warm parser</p>" }));
  for (const prefix of ["<script", "<svg", "<div", '<div title="']) {
    const html = prefix.repeat(Math.ceil(524288 / prefix.length)).slice(0, 524288);
    const raw = JSON.stringify({ format: "html-v1", html });
    const start = performance.now();
    expect(readRichContent(raw)).toBe("");
    expect(performance.now() - start, prefix).toBeLessThan(1000);
  }
});
