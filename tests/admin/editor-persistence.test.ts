import { expect, it } from "vitest";
import { createAdminStore } from "../../src/features/admin/demo/store";
import { ensureDataset } from "../../src/features/admin/demo/registry";
import { createEntityService } from "../../src/features/admin/services/entity-service";
import { readRichContent, writeRichContent } from "../../src/features/admin/content/rich-content";
it.each(["content", "contentEn"] as const)(
  "retains an unchanged excessive %s during metadata edits and permits source repair",
  async (field) => {
    const store = createAdminStore("repair-post-" + crypto.randomUUID());
    try {
      await ensureDataset(store, "posts");
      const post = (await store.list("posts"))[0];
      const raw = JSON.stringify({
        format: "html-v1",
        html: "<b>".repeat(41) + "Giữ nguyên<script>bad()</script>",
      });
      await store.transaction(["posts"], async (tx) => {
        await tx.put("posts", { ...post, [field]: raw });
      });
      const service = createEntityService(store, "posts", () => ({
        userId: "user-1",
        roleId: "super-admin",
      }));
      const updated = await service.update(post.id, { title: "Sửa tiêu đề" }, post.revision);
      expect(updated[field]).toBe(raw);
      expect(updated.title).toBe("Sửa tiêu đề");
      await expect(
        service.update(
          post.id,
          { [field]: JSON.stringify({ format: "html-v1", html: "<i>".repeat(42) }) },
          updated.revision,
        ),
      ).rejects.toMatchObject({
        code: "validation",
        message: expect.stringContaining("Nội dung quá phức tạp"),
      });
      expect((await store.get("posts", post.id))?.[field]).toBe(raw);
      const repaired = await service.update(
        post.id,
        {
          [field]: JSON.stringify({
            format: "html-v1",
            html: "<p>Đã sửa<script>bad()</script></p>",
          }),
        },
        updated.revision,
      );
      expect(readRichContent(repaired[field]!)).toBe("<p>Đã sửa</p>");
    } finally {
      await store.destroy();
    }
  },
);
it.each(["content", "contentEn"])(
  "refuses a complex %s update without overwriting either stored body",
  async (field) => {
    const store = createAdminStore("complex-post-" + crypto.randomUUID());
    try {
      await ensureDataset(store, "posts");
      const post = (await store.list("posts"))[0];
      const service = createEntityService(store, "posts", () => ({
        userId: "user-1",
        roleId: "super-admin",
      }));
      await expect(
        service.update(
          post.id,
          {
            [field]: JSON.stringify({ format: "html-v1", html: "<b>".repeat(41) + "Giữ nội dung" }),
          },
          post.revision,
        ),
      ).rejects.toMatchObject({
        code: "validation",
        message: expect.stringContaining("Nội dung quá phức tạp"),
      });
      expect(await store.get("posts", post.id)).toEqual(post);
    } finally {
      await store.destroy();
    }
  },
);
it("persists optional English independently, sanitizes its body and protects its media references", async () => {
  const store = createAdminStore("english-post-" + crypto.randomUUID());
  const actor = () => ({ userId: "user-1", roleId: "super-admin" });
  try {
    await ensureDataset(store, "posts");
    const p = (await store.list("posts"))[0],
      media = (await store.list("media"))[0];
    const service = createEntityService(store, "posts", actor);
    const contentEn = JSON.stringify({
      format: "html-v1",
      html: `<p>English<script>alert(1)</script></p><img data-media-id="${media.id}" onerror="bad()">`,
    });
    const updated = await service.update(p.id, { titleEn: "English", contentEn }, p.revision);
    expect(updated.content).toBe(writeRichContent(readRichContent(p.content)));
    expect(updated.title).toBe(p.title);
    expect(readRichContent(updated.contentEn!)).toContain("English");
    expect(updated.contentEn).not.toMatch(/script|onerror/);
    await expect(
      service.update(
        p.id,
        { contentEn: writeRichContent('<img data-media-id="missing-en">') },
        updated.revision,
      ),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      createEntityService(store, "media", actor).remove(media.id, media.revision),
    ).rejects.toMatchObject({ code: "validation" });
    const cleared = await service.update(
      p.id,
      { titleEn: "", contentEn: "", seoTitleEn: "", seoDescriptionEn: "" },
      updated.revision,
    );
    expect(cleared.contentEn).toBe("");
    await expect(
      service.update(p.id, { titleEn: "x".repeat(256) }, cleared.revision),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      service.update(p.id, { seoTitleEn: "x".repeat(101) }, cleared.revision),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      service.update(p.id, { seoDescriptionEn: "x".repeat(321) }, cleared.revision),
    ).rejects.toMatchObject({ code: "validation" });
  } finally {
    await store.destroy();
  }
});
it("persists HTML body and image captions through the real post service", async () => {
  const store = createAdminStore("editor-persist-" + crypto.randomUUID());
  try {
    await ensureDataset(store, "posts");
    const p = (await store.list("posts"))[0],
      media = (await store.list("media"))[0];
    const content = writeRichContent(
      `<h2>Giữ nội dung</h2><h4>Thông số</h4><p><span style="color: #ab1234">Màu chữ</span></p><table><tbody><tr><td>120 trang</td></tr></tbody></table><figure><img data-media-id="${media.id}" alt="Sổ" width="320"><figcaption>Chú thích</figcaption></figure>`,
    );
    const updated = await createEntityService(store, "posts", () => ({
      userId: "user-1",
      roleId: "super-admin",
    })).update(p.id, { content }, p.revision);
    expect(readRichContent(updated.content)).toContain("<h2>Giữ nội dung</h2>");
    expect(readRichContent(updated.content)).toContain("<figcaption>Chú thích</figcaption>");
    expect(readRichContent(updated.content)).toContain("<h4>Thông số</h4>");
    expect(readRichContent(updated.content)).toContain("<td>120 trang</td>");
    expect(readRichContent(updated.content)).toContain('width="320"');
    expect(readRichContent(updated.content)).toContain("color: rgb(171, 18, 52)");
    await store.close();
    expect((await store.get("posts", p.id))?.content).toBe(content);
    await expect(
      createEntityService(store, "media", () => ({
        userId: "user-1",
        roleId: "super-admin",
      })).remove(media.id, media.revision),
    ).rejects.toMatchObject({ code: "validation" });
  } finally {
    await store.destroy();
  }
});
it("validates product inline image references and protects them from deletion", async () => {
  const store = createAdminStore("editor-product-media-" + crypto.randomUUID());
  const admin = () => ({ userId: "user-1", roleId: "super-admin" });
  try {
    await ensureDataset(store, "products");
    await ensureDataset(store, "media");
    const p = (await store.list("products"))[0],
      media = (await store.list("media")).find((m) => !p.imageIds.includes(m.id))!;
    const service = createEntityService(store, "products", admin);
    await expect(
      service.update(
        p.id,
        { description: writeRichContent('<img data-media-id="missing">') },
        p.revision,
      ),
    ).rejects.toMatchObject({ code: "validation" });
    await service.update(
      p.id,
      { description: writeRichContent(`<img data-media-id="${media.id}">`) },
      p.revision,
    );
    await expect(
      createEntityService(store, "media", admin).remove(media.id, media.revision),
    ).rejects.toMatchObject({ code: "validation" });
  } finally {
    await store.destroy();
  }
});
