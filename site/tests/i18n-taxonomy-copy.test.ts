import { expect, it } from "vitest";
import { collectionPage } from "@/lib/catalogue-attributes";
import { getAllProducts, collections, productTypes } from "@/data/catalogue";

it("localizes collection themes and storytelling without changing VI order or keys", () => {
  expect(collectionPage("explore-vietnam", "en").themes).toEqual([
    "Places",
    "Streets",
    "Architecture",
    "Food",
    "Culture",
    "Everyday life",
  ]);
  expect(collectionPage("explore-vietnam").themes).toEqual([
    "Nơi chốn",
    "Phố phường",
    "Kiến trúc",
    "Ẩm thực",
    "Văn hoá",
    "Đời thường",
  ]);
  expect(collectionPage("motivation", "en").quote).toBe(
    "One page a day, one small step at a time.",
  );
  expect(collectionPage("motivation").quote).toBe("Mỗi ngày một trang, mỗi trang một bước nhỏ.");
  expect(collectionPage("vietnamese-food", "en").themes).toEqual(["Phở", "Bánh mì", "Cà phê"]);
});
it("uses US spelling in the displayed English seed, not in identities or Vietnamese", () => {
  const english = JSON.stringify(
    [...productTypes, ...collections, ...getAllProducts()].flatMap((record) =>
      Object.values(record)
        .filter((value) => value && typeof value === "object" && "en" in value)
        .map((value) => (value as { en: string }).en),
    ),
  );
  expect(english).not.toMatch(
    /\b(?:colourful|colours?|flavours?|flavourful|travellers?|centre|recognisable|grey)\b/i,
  );
  expect(getAllProducts().find((p) => p.slug === "do-what-you-love-colour-notebook")?.name.en).toBe(
    "Do What You Love in Color",
  );
});
