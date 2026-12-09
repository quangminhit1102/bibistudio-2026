import { z } from "zod";
import type { AdminModels, AdminTransaction, EntityKey } from "./contracts";
import { ServiceError } from "./errors";
import { defaultPermissions, resources } from "../accounts/permissions";
import {
  readRichContent,
  writeRichContent,
  richContentWithinLimits,
  complexityMessage,
} from "../content/rich-content";
export function documentMediaIds(raw: string): string[] {
  const template = document.createElement("template");
  template.innerHTML = readRichContent(raw);
  return [
    ...new Set(
      [...template.content.querySelectorAll("img[data-media-id]")].map((img) =>
        img.getAttribute("data-media-id")!,
      ),
    ),
  ];
}
const name = z.string().trim().min(1, "Vui lòng nhập tên").max(200);
const amount = z.number().int().min(0, "Giá trị không được âm");
const catalogue = z
  .object({
    name,
    slug: name,
    price: amount,
    stock: amount,
    reserved: amount,
    status: z.enum(["draft", "published", "hidden"]),
    imageIds: z.array(z.string()).max(10),
    tags: z.array(z.string()),
    seoTitle: z.string().max(100),
    seoDescription: z.string().max(320),
  })
  .passthrough();
const postBodies = (before?: AdminModels["posts"]) => ({
  content: z
    .string()
    .refine(
      (value) => value === before?.content || richContentWithinLimits(value),
      complexityMessage,
    ),
  contentEn: z
    .string()
    .refine(
      (value) => new TextEncoder().encode(value).length <= 0xffffffff,
      "Nội dung tiếng Anh quá dài",
    )
    .refine(
      (value) => value === before?.contentEn || richContentWithinLimits(value),
      complexityMessage,
    )
    .optional(),
});
export const schemas = {
  customers: z
    .object({
      name,
      kind: z.enum(["bookstore", "individual", "company"]),
      address: z.string().max(1000),
      vatRate: z.number().min(0).max(100),
      notes: z.string().max(5000),
      active: z.boolean(),
      phone: z.string().max(50).optional(),
      email: z.union([z.literal(""), z.string().email()]).optional(),
    })
    .passthrough(),
  products: catalogue.extend({
    seoTitleEn: z.string().max(100).optional(),
    seoDescriptionEn: z.string().max(320).optional(),
    productCode: z
      .string()
      .trim()
      .regex(/^\d{1,64}$/, "Mã sản phẩm chỉ gồm chữ số"),
    productType: name,
    collection: name,
    categoryId: z.string(),
    shortDescription: z.string(),
    compareAt: amount,
    nameEn: z.string().max(255).nullable().optional(),
    shortDescriptionEn: z.string().nullable().optional(),
    descriptionEn: z.string().nullable().optional(),
    dimensions: z.string().max(100).nullable().optional(),
    pages: z.string().max(50).nullable().optional(),
    materialVi: z.string().max(255).nullable().optional(),
    materialEn: z.string().max(255).nullable().optional(),
    formatVi: z.string().max(100).nullable().optional(),
    formatEn: z.string().max(100).nullable().optional(),
    occasion: z.string().max(64).nullable().optional(),
    featured: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
    imageAltVi: z.string().max(255).nullable().optional(),
    imageAltEn: z.string().max(255).nullable().optional(),
  }),
  books: catalogue.extend({
    isbn: name,
    authorIds: z.array(z.string()).min(1),
    publisherId: name,
    genreIds: z.array(z.string()),
    year: z.number().int().min(1000).max(2100),
    language: name,
  }),
  categories: z
    .object({
      name,
      nameEn: z.string().max(191).optional(),
      slug: name,
      parentId: z.string().nullable(),
      kind: z.enum(["product", "content", "genre"]),
      position: amount,
      active: z.boolean(),
    })
    .passthrough(),
  productTypes: z
    .object({
      name,
      code: z
        .string()
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Mã chỉ gồm chữ thường, số và dấu gạch nối"),
      slug: name,
      position: amount,
      active: z.boolean(),
    })
    .passthrough(),
  authors: z.object({ name }).passthrough(),
  publishers: z
    .object({ name, email: z.union([z.literal(""), z.string().email()]).optional() })
    .passthrough(),
  users: z
    .object({ name, email: z.string().email(), roleId: name, active: z.boolean() })
    .passthrough(),
  roles: z
    .object({
      name,
      permissions: z.record(
        z.enum(resources as [(typeof resources)[number], ...(typeof resources)[number][]]),
        z.array(
          z.enum(["view", "create", "update", "design", "publish", "delete", "export", "settings"]),
        ),
      ),
    })
    .passthrough(),
  posts: z
    .object({
      title: name,
      titleEn: z.string().max(255).optional(),
      excerptEn: z
        .string()
        .refine(
          (value) => new TextEncoder().encode(value).length <= 65535,
          "Tóm tắt tiếng Anh quá dài",
        )
        .optional(),
      ...postBodies(),
      seoTitleEn: z.string().max(100).optional(),
      seoDescriptionEn: z.string().max(320).optional(),
      slug: name,
      excerpt: z.string().max(1000),
      authorId: name,
      categoryId: z.string(),
      status: z.enum(["draft", "published"]),
      publishAt: z.string().nullable(),
      imageId: z.string().nullable(),
      seoTitle: z.string().max(100),
      seoDescription: z.string().max(320),
      readTime: z.string().max(50).nullable().optional(),
      coverImageId: z.string().max(200).nullable().optional(),
    })
    .passthrough(),
};
export async function validateRecord<K extends EntityKey>(
  entity: K,
  row: AdminModels[K],
  tx: AdminTransaction,
  old?: AdminModels[K],
) {
  const schema =
    entity === "posts" && old
      ? schemas.posts.extend(postBodies(old as AdminModels["posts"]))
      : schemas[entity as keyof typeof schemas];
  if (schema) {
    const result = schema.safeParse(row);
    if (!result.success)
      throw new ServiceError(
        "validation",
        result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
  }
  const records = await tx.list(entity);
  if (
    entity === "roles" &&
    row.id === "super-admin" &&
    JSON.stringify((row as AdminModels["roles"]).permissions) !==
      JSON.stringify(defaultPermissions("super-admin"))
  )
    throw new ServiceError("validation", "Quyền của Super Admin được bảo vệ.");
  for (const field of ["productCode", "slug", "isbn", "email"]) {
    if (entity === "customers" && field === "email") continue;
    const value = (row as unknown as Record<string, unknown>)[field];
    if (
      value &&
      records.some(
        (r) => r.id !== row.id && (r as unknown as Record<string, unknown>)[field] === value,
      )
    )
      throw new ServiceError("validation", `${field} đã tồn tại.`);
  }
  if (entity === "productTypes") {
    const type = row as AdminModels["productTypes"];
    if (
      (records as AdminModels["productTypes"][]).some(
        (r) => r.id !== type.id && r.code === type.code,
      )
    )
      throw new ServiceError("validation", "code đã tồn tại.");
    if (old && (old as AdminModels["productTypes"]).code !== type.code)
      throw new ServiceError("validation", "Không thể đổi mã của loại sản phẩm.");
  }
  if (entity === "categories") {
    const c = row as AdminModels["categories"];
    const all = await tx.list("categories");
    let parent = c.parentId;
    const seen = new Set([c.id]);
    while (parent) {
      if (seen.has(parent))
        throw new ServiceError("validation", "Danh mục không được chứa vòng lặp.");
      seen.add(parent);
      const p = all.find((r) => r.id === parent);
      if (!p || p.kind !== c.kind)
        throw new ServiceError("validation", "Danh mục cha không hợp lệ.");
      parent = p.parentId;
    }
  }
  if (entity === "users") {
    const user = row as AdminModels["users"];
    if (
      !(await tx.get("roles", user.roleId)) &&
      !["super-admin", "administrator", "manager", "editor", "viewer"].includes(user.roleId)
    )
      throw new ServiceError("validation", "Vai trò không tồn tại.");
    const before = old as AdminModels["users"] | undefined;
    if (
      before?.roleId === "super-admin" &&
      before.active &&
      (user.roleId !== "super-admin" || !user.active)
    ) {
      const others = (await tx.list("users")).filter(
        (u) => u.id !== user.id && u.active && u.roleId === "super-admin",
      );
      if (!others.length)
        throw new ServiceError("validation", "Không thể hạ quyền Super Admin cuối cùng.");
    }
  }
  if (entity === "books") {
    const b = row as AdminModels["books"];
    for (const id of b.authorIds)
      if (!(await tx.get("authors", id)))
        throw new ServiceError("validation", "Tác giả không tồn tại.");
    if (!(await tx.get("publishers", b.publisherId)))
      throw new ServiceError("validation", "Nhà xuất bản không tồn tại.");
    for (const id of b.genreIds) {
      const genre = await tx.get("categories", id);
      if (genre?.kind !== "genre") throw new ServiceError("validation", "Thể loại không tồn tại.");
    }
  }
  if (entity === "posts") {
    const p = row as AdminModels["posts"];
    if (!p.authorId || !(await tx.get("users", p.authorId)))
      throw new ServiceError("validation", "Tác giả bài viết không tồn tại.");
    if (p.categoryId && (await tx.get("categories", p.categoryId))?.kind !== "content")
      throw new ServiceError("validation", "Chuyên mục không tồn tại.");
    const before = old as AdminModels["posts"] | undefined;
    const retained = (field: "content" | "contentEn") =>
      before && p[field] === before[field] && !richContentWithinLimits(p[field] ?? "");
    const retainContent = retained("content");
    const retainEnglish = retained("contentEn");
    if (!retainContent) p.content = writeRichContent(readRichContent(p.content));
    if (!retainEnglish && p.contentEn) p.contentEn = writeRichContent(readRichContent(p.contentEn));
    for (const id of [
      ...(retainContent ? [] : documentMediaIds(p.content)),
      ...(retainEnglish ? [] : documentMediaIds(p.contentEn ?? "")),
      ...(p.imageId ? [p.imageId] : []),
    ])
      if (!(await tx.get("media", id)))
        throw new ServiceError("validation", "Ảnh bài viết không tồn tại.");
    if (p.publishAt && !Number.isFinite(Date.parse(p.publishAt)))
      throw new ServiceError("validation", "Ngày xuất bản không hợp lệ.");
  }
  if (entity === "products" || entity === "books") {
    const p = row as AdminModels["products"];
    if (entity === "products" && typeof p.description === "string") {
      p.description = writeRichContent(readRichContent(p.description));
      for (const id of documentMediaIds(p.description))
        if (!(await tx.get("media", id)))
          throw new ServiceError("validation", "Ảnh trong mô tả không tồn tại.");
    }
    if (p.reserved > p.stock)
      throw new ServiceError("validation", "Tồn kho không thể thấp hơn lượng đã giữ.");
    if (
      entity === "products" &&
      p.categoryId &&
      (await tx.get("categories", p.categoryId))?.kind !== "product"
    )
      throw new ServiceError("validation", "Danh mục sản phẩm không tồn tại.");
    for (const id of p.imageIds)
      if (!(await tx.get("media", id)))
        throw new ServiceError("validation", "Ảnh sản phẩm không tồn tại.");
  }
}
export async function assertDeletable(entity: EntityKey, id: string, tx: AdminTransaction) {
  if (entity === "productTypes") {
    const code = (await tx.get("productTypes", id))?.code;
    if ((await tx.list("products")).some((p) => p.productType === code))
      throw new ServiceError("validation", "Loại sản phẩm đang được dùng bởi sản phẩm.");
  }
  if (entity === "customers" && (await tx.list("purchaseSlips")).some((s) => s.customerId === id))
    throw new ServiceError(
      "validation",
      "Khách đã có phiếu mua hàng; hãy ngừng sử dụng thay vì xóa.",
    );
  if (
    entity === "products" &&
    (await tx.list("purchaseSlips")).some((s) => s.items.some((i) => i.productId === id))
  )
    throw new ServiceError("validation", "Sản phẩm đã có phiếu mua hàng; hãy ẩn thay vì xóa.");
  const used = (
    await Promise.all(
      ["books", "products", "posts", "categories", "users", "orders"].map((e) =>
        tx.list(e as EntityKey),
      ),
    )
  ).flat();
  const referenceFields = [
    "authorIds",
    "publisherId",
    "genreIds",
    "categoryId",
    "parentId",
    "roleId",
    "authorId",
    "imageIds",
    "imageId",
  ];
  for (const row of used) {
    if (
      entity === "media" &&
      (("content" in row && documentMediaIds(String(row.content)).includes(id)) ||
        ("contentEn" in row && documentMediaIds(String(row.contentEn ?? "")).includes(id)) ||
        ("description" in row &&
          typeof row.description === "string" &&
          documentMediaIds(row.description).includes(id)))
    )
      throw new ServiceError("validation", "Ảnh đang được sử dụng trong nội dung bài viết.");
    if (entity === "users" && row.id === id) continue;
    const value = row as unknown as Record<string, unknown>;
    for (const field of referenceFields) {
      const v = value[field];
      if (v === id || (Array.isArray(v) && v.includes(id)))
        throw new ServiceError(
          "validation",
          "Dữ liệu đang được sử dụng. Hãy chuyển liên kết trước khi xóa.",
        );
    }
  }
  if (entity === "products" || entity === "books")
    for (const o of await tx.list("orders"))
      if (o.items.some((i) => i.id === id && i.entity === entity))
        throw new ServiceError("validation", "Sản phẩm có lịch sử đơn hàng; hãy ẩn thay vì xóa.");
  if (entity === "users") {
    const u = await tx.get("users", id);
    if (
      u?.roleId === "super-admin" &&
      (await tx.list("users")).filter((r) => r.active && r.roleId === "super-admin").length <= 1
    )
      throw new ServiceError("validation", "Không thể xóa Super Admin cuối cùng.");
  }
}
