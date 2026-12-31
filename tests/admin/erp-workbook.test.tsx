import { test, expect } from "vitest";
import { validateRows } from "@/features/admin/erp/validate-rows";
import { docx } from "@/features/admin/sales/word";
import { unzipSync, strFromU8 } from "fflate";
const p = ["Mã SKU", "Mã khách", "Giá"],
  s = ["Mã SKU", "Số lượng"];
test("receipt validates quantities, duplicates and fields", () => {
  expect(validateRows([s, ["001", "2,5"]])[0].value).toBe("2.5");
  for (const a of [
    [s, ["x", 0]],
    [s, ["x", 1], ["x", 2]],
    [p, ["x", 2]],
    [s, ["x", "=1+1"]],
  ])
    expect(() => validateRows(a)).toThrow();
});
test("Word uses editable text, fixed widths and repeating headers", () => {
  const archive = unzipSync(
    docx(
      '<h1>Sổ &amp; bút</h1><table><colgroup><col style="width:100%"></colgroup><thead><tr><th>Tên</th></tr></thead><tbody><tr><td>&lt;x&gt;</td></tr></tbody></table><p class="words">Hai</p>',
    ),
  );
  const xml = strFromU8(archive["word/document.xml"]);
  expect(
    new DOMParser().parseFromString(xml, "application/xml").querySelector("parsererror"),
  ).toBeNull();
  for (const v of ["Sổ &amp; bút", "&lt;x&gt;", "tblHeader", "fixed", "cantSplit"])
    expect(xml).toContain(v);
});
