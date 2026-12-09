import { useEffect, useState } from "react";
import { z } from "zod/v4";
import { heroSettingsSchema } from "@/components/hero/hero-content";
import { heroDesignSchema } from "../../backend/src/homepage/design";
import { heroHref } from "@/components/hero/hero-links";
import {
  HERO_DESCRIPTION_MAX_LENGTH,
  type PublicHomepage,
} from "../../backend/src/homepage/contracts";
export type { PublicHomepage } from "../../backend/src/homepage/contracts";

const empty: PublicHomepage = { blocks: [], generatedAt: "" };
const timestamp = z.string().datetime({ offset: true }),
  text = z.string().max(4000),
  optionalTime = timestamp.nullable();
const imagePath = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return [value, decodeURIComponent(value)].every(
        (path) =>
          path.startsWith("/") &&
          !path.startsWith("//") &&
          !/[\\\s\p{C}\p{Z}?#]/u.test(path) &&
          !path.split("/").some((part) => part === "." || part === ".."),
      );
    } catch {
      return false;
    }
  });
const image = z
  .object({
    url: imagePath,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
  })
  .refine((value) => value.width * value.height <= 16000000);
const ctaUrl = z
  .string()
  .max(2048)
  .refine((value) => value === "" || heroHref(value, "vi") !== "");
const imageReference = z.union([imagePath, z.string().uuid()]);
const slide = z.object({
  design: heroDesignSchema.nullable().default(null),
  id: z.string().uuid(),
  blockId: z.string().uuid(),
  position: z.number().int().nonnegative(),
  active: z.boolean(),
  title: text.refine((value) => Boolean(value.trim())),
  titleEn: text,
  subtitle: text,
  subtitleEn: text,
  description: z.string().max(HERO_DESCRIPTION_MAX_LENGTH),
  descriptionEn: z.string().max(HERO_DESCRIPTION_MAX_LENGTH),
  primaryText: text,
  primaryTextEn: text,
  primaryUrl: ctaUrl,
  secondaryText: text,
  secondaryTextEn: text,
  secondaryUrl: ctaUrl,
  imageDesktop: imageReference,
  imageTablet: imageReference.nullable(),
  imageMobile: imageReference.nullable(),
  desktop: image,
  tablet: image.nullable(),
  mobile: image.nullable(),
  alt: text,
  altEn: text,
  imageTitle: text,
  imageTitleEn: text,
  trackingKey: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,128}$/)
    .nullable(),
  focalX: z.number().min(0).max(100),
  focalY: z.number().min(0).max(100),
  publishAt: optionalTime,
  expireAt: optionalTime,
  revision: z.number().int().positive(),
  archivedAt: optionalTime,
  createdAt: timestamp,
  updatedAt: timestamp,
});
const schema = z.object({
  blocks: z.array(
    z.object({
      id: z.string().uuid(),
      pageKey: z.literal("/"),
      blockType: z.literal("hero_slider"),
      position: z.number().int().nonnegative(),
      enabled: z.boolean(),
      settings: heroSettingsSchema,
      slides: z.array(slide),
      revision: z.number().int().positive(),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
  ),
  generatedAt: timestamp,
});
function validated(value: unknown): PublicHomepage | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return null;
  const now = Date.parse(parsed.data.generatedAt);
  return {
    ...parsed.data,
    blocks: parsed.data.blocks
      .filter((block) => block.enabled)
      .map((block) => ({
        ...block,
        slides: block.slides.filter(
          (slide) =>
            slide.blockId === block.id &&
            slide.active &&
            !slide.archivedAt &&
            (!slide.publishAt || Date.parse(slide.publishAt) <= now) &&
            (!slide.expireAt || Date.parse(slide.expireAt) > now),
        ),
      }))
      .filter((block) => block.slides.length > 0),
  };
}

export async function getPublicHomepage(signal?: AbortSignal): Promise<PublicHomepage> {
  return (await fetchPublicHomepage(signal)) ?? empty;
}
async function fetchPublicHomepage(signal?: AbortSignal): Promise<PublicHomepage | null> {
  if (typeof fetch !== "function" || signal?.aborted) return null;
  const controller = new AbortController(),
    abort = () => {
      clearTimeout(timeout);
      controller.abort();
    };
  let rejectAbort!: () => void;
  const abandoned = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(new DOMException("Aborted", "AbortError"));
  });
  controller.signal.addEventListener("abort", rejectAbort, { once: true });
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 1500);
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch("/api/public/homepage", {
          signal: controller.signal,
          cache: "no-cache",
          headers: { Accept: "application/json" },
        });
        return response.ok ? validated(await response.json()) : null;
      })(),
      abandoned,
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", rejectAbort);
  }
}

export function useHomepageRefresh(initial?: PublicHomepage): PublicHomepage {
  const [homepage, setHomepage] = useState(() => validated(initial) ?? empty);
  useEffect(() => {
    setHomepage(validated(initial) ?? empty);
  }, [initial]);
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined,
      request: AbortController | undefined,
      stopped = false;
    const refresh = () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      void fetchPublicHomepage(current.signal).then((value) => {
        if (value && !stopped && !current.signal.aborted) setHomepage(value);
      });
    };
    const schedule = (fetchNow: boolean) => {
      clearInterval(interval);
      interval = undefined;
      if (document.visibilityState !== "hidden") {
        if (fetchNow) refresh();
        interval = setInterval(refresh, 60000);
      } else request?.abort();
    };
    const visible = () => schedule(true);
    schedule(false);
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      clearInterval(interval);
      request?.abort();
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return homepage;
}
