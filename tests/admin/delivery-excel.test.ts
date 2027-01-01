import { unzipSync, strFromU8 } from "fflate";
import { test, expect } from "vitest";
import { deliverySheet, deliveryWorkbook } from "../../src/features/admin/sales/excel";
import { printDocument } from "../../src/features/admin/sales/print-document";
import type { PrintDraft } from "../../src/features/admin/sales/print-draft";
for (const billing of [false, true])
  test("Excel follows the printed slip, invoice and VAT " + billing, async () => {
    const d: PrintDraft = {
      company: "BiBi",
      companyAddress: "A",
      phone: "001",
      title: "PHIẾU GIAO HÀNG",
      date: "2027-01-01",
      number: billing ? "PMH-1" : "",
      customer: "Mây",
      customerAddress: "Cửa hàng",
      vat: billing,
      vatRate: "10",
      receiverRole: "Người nhận hàng",
      issuerRole: "Người lập phiếu",
      signatureHint: "Ký và ghi rõ họ tên",
      receiverName: "",
      issuerName: "Mai",
      invoice: billing
        ? {
            companyName: "A & B",
            billingAddress: "Công ty",
            taxCode: "0001",
            invoiceEmails: "a@example.org",
          }
        : undefined,
      items: [
        {
          id: "a",
          productId: "p",
          code: "001234",
          name: "Sổ",
          unit: "Cái",
          price: 100,
          quantity: 1,
        },
      ],
    };
    const a = {
      subtotal: "100",
      vatAmount: billing ? "10" : "0",
      total: billing ? "110" : "100",
      words: "Bằng chữ",
      amounts: ["100"],
    };
    const html = new DOMParser().parseFromString(printDocument(d, a), "text/html");
    const rows = deliverySheet(d, a);
    const values = rows
      .flat()
      .map((c) => (c && typeof c === "object" && "value" in c ? c.value : null));
    for (const el of html.querySelectorAll(
      ".company p,h1,.document-number,.customer p,.billing > *,th,.sum-label,.words,.signatures p",
    ))
      expect(values).toContain(el.textContent);
    expect(values).toContain("001234");
    expect(values.includes("VAT 10%")).toBe(billing);
    expect(values.includes("Thông tin xuất hóa đơn")).toBe(billing);
    expect(values.filter((v) => v === "Ngày 1 Tháng 1 Năm 2027")).toHaveLength(2);

    const blob = await deliveryWorkbook(d, a);
    const archive = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const xml = (path: string) =>
      new DOMParser().parseFromString(strFromU8(archive[path]), "application/xml");
    const sheet = xml("xl/worksheets/sheet1.xml");
    expect(sheet.querySelectorAll("sheetViews")).toHaveLength(1);
    expect(sheet.querySelector("pageSetup")?.getAttribute("paperSize")).toBe("9");
    expect(sheet.querySelector("pageSetup")?.getAttribute("fitToWidth")).toBe("1");
    const names = xml("xl/workbook.xml").querySelectorAll("definedName");
    expect(Array.from(names, (n) => n.textContent)).toEqual([
      "Sheet1!$A$1:$G$" + rows.length,
      billing ? "Sheet1!$15:$15" : "Sheet1!$8:$8",
    ]);
    expect(xml("xl/styles.xml").querySelectorAll('cellStyle[name="Normal"]')).toHaveLength(1);
  });
