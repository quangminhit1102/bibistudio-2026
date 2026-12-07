import type { AdminStore, DemoSession, MediaAsset } from "../../services/contracts";
import { requirePermission, can } from "../../accounts/permissions";
import { ServiceError } from "../../services/errors";
import { validateImageFile, validateMediaUpload } from "./limits";
export function createMediaService(
  store: AdminStore,
  session: () => DemoSession | null,
  scope: "content" | "products" | "bookstore" | "homepage" = "content",
) {
  const generation = store.generation;
  return {
    async import(files: File[]) {
      const s = session();
      const role = s && s.kind !== "http" ? await store.get("roles", s.roleId) : undefined;
      requirePermission(
        s,
        scope,
        scope === "homepage" && !can(s, scope, "create", role) ? "update" : "create",
        role,
      );
      if (files.length > 10) throw new ServiceError("validation", "Tối đa10 ảnh mỗi lần nhập.");
      const prepared: { asset: MediaAsset; blob: Blob }[] = [];
      for (const file of files) {
        await (scope === "homepage" ? validateMediaUpload(file) : validateImageFile(file));
        const image = await createImageBitmap(file);
        if (
          !image.width ||
          !image.height ||
          image.width * image.height > (scope === "homepage" ? 16000000 : 40000000)
        ) {
          image.close();
          throw new ServiceError(
            "validation",
            `Ảnh quá lớn hoặc không hợp lệ (tối đa${scope === "homepage" ? 16 : 40} megapixel).`,
          );
        }
        const now = new Date().toISOString(),
          id = crypto.randomUUID();
        prepared.push({
          asset: {
            id,
            name: file.name,
            mime: file.type,
            size: file.size,
            width: image.width,
            height: image.height,
            blobKey: id,
            createdAt: now,
            updatedAt: now,
            revision: 1,
          },
          blob: file,
        });
        image.close();
      }
      if (store.generation !== generation)
        throw new ServiceError(
          "aborted",
          "Thao tác nhập ảnh đã bị hủy do phiên/reset dữ liệu thay đổi.",
        );
      await store.importMedia(prepared, s!.userId);
      return prepared.map((p) => p.asset);
    },
    async openBlob(id: string) {
      const s = session();
      requirePermission(
        s,
        scope,
        "view",
        s && s.kind !== "http" ? await store.get("roles", s.roleId) : undefined,
      );
      const asset = await store.get("media", id);
      if (!asset) throw new ServiceError("not-found", "Không tìm thấy ảnh.");
      const blob = await store.getBlob(asset.blobKey);
      if (!blob) throw new ServiceError("storage", "Dữ liệu ảnh không còn trong trình duyệt.");
      return blob;
    },
  };
}
