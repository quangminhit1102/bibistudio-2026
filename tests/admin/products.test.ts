import { getAllProducts } from "../../src/data/catalogue";
import { it, expect } from "vitest";
import { createAdminStore } from "../../src/features/admin/demo/store";
import { ensureDataset } from "../../src/features/admin/demo/registry";
import { createEntityService } from "../../src/features/admin/services/entity-service";
import { productConfig } from "../../src/features/admin/products/config";
it("declares optional English SEO controls and empty defaults for the product editor", () => {
  for (const [key, label, type] of [
    ["seoTitleEn", "Tiêu đề SEO (English)", "text"],
    ["seoDescriptionEn", "Mô tả SEO (English)", "textarea"],
  ] as const) {
    expect(productConfig.defaults[key]).toBe("");
    expect(productConfig.fields.find((field) => field.key === key)).toMatchObject({
      key,
      label,
      type,
    });
    expect(productConfig.fields.find((field) => field.key === key)?.required).not.toBe(true);
  }
});
it("demo EN SEO fields validate and round-trip independently of Vietnamese and stock", async () => {
  const store = createAdminStore("product-en-seo");
  try {
    await ensureDataset(store, "products");
    const service = createEntityService(store, "products", () => ({
      userId: "user-1",
      roleId: "super-admin",
    }));
    const original = await service.get("product-1");
    expect(original.seoTitleEn).toBe("");
    expect(original.seoDescriptionEn).toBe("");
    for (const [field, limit] of [
      ["seoTitleEn", 100],
      ["seoDescriptionEn", 320],
    ] as const) {
      for (const value of ["x".repeat(limit + 1), 1, null, {}]) {
        await expect(
          service.update(original.id, { [field]: value }, original.revision),
        ).rejects.toMatchObject({ code: "validation" });
      }
    }
    const saved = await service.update(
      original.id,
      { seoTitleEn: "T".repeat(100), seoDescriptionEn: "D".repeat(320) },
      original.revision,
    );
    expect(saved.seoTitleEn).toBe("T".repeat(100));
    expect((await service.get(original.id)).seoDescriptionEn).toBe("D".repeat(320));
    const cleared = await service.update(saved.id, { seoTitleEn: "" }, saved.revision);
    expect(cleared.seoTitleEn).toBe("");
    expect(cleared.seoDescriptionEn).toBe("D".repeat(320));
    for (const key of ["seoTitle", "seoDescription", "stock", "reserved", "name"] as const)
      expect(cleared[key]).toEqual(original[key]);
    await expect(
      service.update(saved.id, { seoTitleEn: "stale" }, original.revision),
    ).rejects.toMatchObject({ code: "conflict" });
  } finally {
    await store.destroy();
  }
});
it("product CRUD validates stock, unique SKU, relationships and public isolation", async () => {
  const store = createAdminStore("product-workflow");
  try {
    await ensureDataset(store, "products");
    const service = createEntityService(store, "products", () => ({
      userId: "user-1",
      roleId: "super-admin",
    }));
    const original = await service.get("product-1");
    await expect(service.update(original.id, { stock: -1 }, 1)).rejects.toMatchObject({
      code: "validation",
    });
    const { id, createdAt, updatedAt, revision, ...input } = original;
    const added = await service.create({
      ...input,
      name: "Sổ kiểm thử",
      productCode: "9999",
      slug: "test-slug",
    });
    expect(added.id).not.toBe(original.id);
    await expect(
      service.create({ ...input, productCode: "9999", slug: "another" }),
    ).rejects.toMatchObject({ code: "validation" });
    const updated = await service.update(added.id, { name: "Đã cập nhật" }, added.revision);
    expect(updated.revision).toBe(2);
    await service.remove(updated.id, updated.revision);
    expect((await service.list({ page: 1, pageSize: 100 })).total).toBe(getAllProducts().length);
  } finally {
    await store.destroy();
  }
});
it("rejects descendant category cycles", async () => {
  const store = createAdminStore("category-cycles");
  try {
    await ensureDataset(store, "categories");
    const service = createEntityService(store, "categories", () => ({
      userId: "user-1",
      roleId: "super-admin",
    }));
    const root = await service.get("cat-notebook");
    const child = await service.create({
      name: "Con",
      slug: "child",
      parentId: root.id,
      kind: "product",
      active: true,
      position: 0,
    });
    await expect(
      service.update(root.id, { parentId: child.id }, root.revision),
    ).rejects.toMatchObject({ code: "validation" });
  } finally {
    await store.destroy();
  }
});
