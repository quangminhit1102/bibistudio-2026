import { AdminHttpError, type AdminHttpClient } from "@/lib/admin-http";
import type {
  HeroSlideDto,
  HeroSlideInput,
  HeroSettings,
  PageBlockDto,
  HeroStatus,
} from "../../../../../backend/src/homepage/contracts";
import type { ListResult } from "../../services/contracts";
import type { HeroImage } from "../../../../../backend/src/homepage/contracts";
type HeroMedia = { id: string; width: number; height: number; mime: string };
export async function loadHeroMedia(http: AdminHttpClient, references: string[]) {
  const ids = [...new Set(references.filter((ref) => !ref.startsWith("/")))];
  if (!ids.length) return new Map<string, HeroMedia>();
  const result = await http.request<{ items: HeroMedia[] }>(
    "/api/media?ids=" + encodeURIComponent(ids.join(",")),
  );
  return new Map(result.items.map((asset) => [asset.id, asset]));
}
export async function resolveHeroImage(
  reference: string,
  http: AdminHttpClient,
  media?: ReadonlyMap<string, HeroMedia>,
): Promise<HeroImage> {
  const url = reference.startsWith("/") ? reference : "/api/media/" + encodeURIComponent(reference);
  if (!reference.startsWith("/")) {
    const asset = (media ?? (await loadHeroMedia(http, [reference]))).get(reference);
    if (asset && asset.width > 0 && asset.height > 0)
      return { url, width: asset.width, height: asset.height, mime: asset.mime };
    throw new Error("Không đọc được thông tin ảnh. Vui lòng chọn lại.");
  }
  return new Promise((resolve, reject) => {
    const image = new Image(),
      timer = setTimeout(() => {
        image.onload = null;
        image.onerror = null;
        reject(new Error("Không đọc được ảnh. Vui lòng chọn lại."));
      }, 10000);
    image.onload = () => {
      clearTimeout(timer);
      if (!image.naturalWidth || !image.naturalHeight)
        reject(new Error("Kích thước ảnh không hợp lệ."));
      else
        resolve({
          url,
          width: image.naturalWidth,
          height: image.naturalHeight,
          mime: /\.png$/i.test(url)
            ? "image/png"
            : /\.webp$/i.test(url)
              ? "image/webp"
              : "image/jpeg",
        });
    };
    image.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Không đọc được ảnh. Vui lòng chọn lại."));
    };
    image.src = url;
  });
}
export const HOME_HERO_BLOCK_ID = "00000000-0000-4000-8000-000000000001";
export interface SlideQuery {
  blockId: string;
  search?: string;
  status?: HeroStatus | "all";
  page?: number;
  pageSize?: number;
  sort?: {
    field: "title" | "status" | "publishAt" | "expireAt" | "position" | "createdAt";
    direction: "asc" | "desc";
  };
}
export type BulkAction = "enable" | "disable" | "delete";
export interface BulkResult {
  updated: number;
  failures: { id: string; message: string; code: string; status: number }[];
}
const conflict = () =>
  new AdminHttpError(
    409,
    "ORDER_SCOPE_CHANGED",
    "Danh sách đã thay đổi. Vui lòng tải lại và thử lại.",
  );
export function createHomepageClient(http: AdminHttpClient) {
  const slide = (id: string) => "/api/hero-slides/" + encodeURIComponent(id),
    block = (id: string) => "/api/homepage/blocks/" + encodeURIComponent(id);
  const lifecycle = (id: string, action: string, revision: number) =>
    http.request<HeroSlideDto>(slide(id) + "/" + action, { method: "POST", body: { revision } });
  const client = {
    getDefaultImport: (signal?: AbortSignal) =>
      http.request<{ available: boolean; eligible: boolean; slideCount: number }>(
        block(HOME_HERO_BLOCK_ID) + "/default-import",
        { signal },
      ),
    importDefaults: () =>
      http.request<{ block: PageBlockDto; imported: number }>(
        block(HOME_HERO_BLOCK_ID) + "/default-import",
        { method: "POST", body: {} },
      ),
    getBlock: (id: string) => http.request<PageBlockDto>(block(id)),
    updateBlock: (
      id: string,
      input: { settings: HeroSettings; enabled: boolean; position: number },
      revision: number,
    ) => http.request<PageBlockDto>(block(id), { method: "PUT", body: { ...input, revision } }),
    listSlides: (input: SlideQuery, signal?: AbortSignal) => {
      const { sort, ...fields } = input,
        q = new URLSearchParams();
      for (const [key, value] of Object.entries(fields))
        if (value !== undefined && value !== "") q.set(key, String(value));
      if (sort) {
        q.set("sort", sort.field);
        q.set("dir", sort.direction);
      }
      return http.request<ListResult<HeroSlideDto>>("/api/hero-slides?" + q, { signal });
    },
    getSlide: (id: string) => http.request<HeroSlideDto>(slide(id)),
    createSlide: (input: HeroSlideInput) =>
      http.request<HeroSlideDto>("/api/hero-slides", { method: "POST", body: input }),
    updateSlide: (id: string, input: Partial<HeroSlideInput>, revision: number) =>
      http.request<HeroSlideDto>(slide(id), { method: "PUT", body: { ...input, revision } }),
    deleteSlide: (id: string, revision: number) =>
      http.request<{ id: string }>(slide(id), { method: "DELETE", body: { revision } }),
    duplicateSlide: (id: string, revision: number) => lifecycle(id, "duplicate", revision),
    archiveSlide: (id: string, revision: number) => lifecycle(id, "archive", revision),
    restoreSlide: (id: string, revision: number) => lifecycle(id, "restore", revision),
    bulkSlides: (action: BulkAction, records: { id: string; revision: number }[]) =>
      http.request<BulkResult>("/api/hero-slides/bulk", {
        method: "POST",
        body: { action, records },
      }),
    reorderSlides: (input: { blockId: string; revision: number; ids: string[] }) =>
      http.request<{ block: PageBlockDto; slides: HeroSlideDto[] }>("/api/hero-slides/reorder", {
        method: "PUT",
        body: input,
      }),
    async listAllSlideIds(blockId: string): Promise<{ ids: string[]; blockRevision: number }> {
      const before = await client.getBlock(blockId),
        ids: string[] = [];
      let total: number | undefined;
      for (let page = 1; ; page++) {
        const result = await client.listSlides({
          blockId,
          status: "all",
          page,
          pageSize: 200,
          sort: { field: "position", direction: "asc" },
        });
        if (
          !Number.isInteger(result.total) ||
          result.total < 0 ||
          result.total > 3000 ||
          result.page !== page ||
          !Array.isArray(result.items) ||
          result.items.length > 200 ||
          (total !== undefined && result.total !== total)
        )
          throw conflict();
        total = result.total;
        ids.push(...result.items.map((row) => row.id));
        if (ids.length > total || new Set(ids).size !== ids.length) throw conflict();
        if (ids.length === total) break;
        if (result.items.length !== 200) throw conflict();
      }
      const after = await client.getBlock(blockId);
      if (after.revision !== before.revision) throw conflict();
      return { ids, blockRevision: after.revision };
    },
  };
  return client;
}
export type HomepageClient = ReturnType<typeof createHomepageClient>;
