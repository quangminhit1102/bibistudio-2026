import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const approved = JSON.parse(readFileSync("site/tests/fixtures/hero-controls-a.json", "utf8"));
const photos = JSON.parse(readFileSync("site/tests/fixtures/photo-row-controls.json", "utf8"));

export function approvedHomeOutput<T extends { markupSha256: string; textNodes: string[] }>(
  record: T,
): T {
  const textNodes = [...record.textNodes];
  const at = textNodes.indexOf(approved.textNodeInsertion.after);
  assert(at >= 0, "Frozen hero CTA boundary missing");
  textNodes.splice(at + 1, 0, approved.textNodeInsertion.value);
  assert.equal(photos.previousMarkupSha256, approved.markupSha256);
  return { ...record, markupSha256: photos.markupSha256, textNodes };
}
