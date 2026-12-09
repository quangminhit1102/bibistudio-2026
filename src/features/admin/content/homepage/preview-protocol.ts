import { z } from "zod/v4";
import { heroSlideInputSchema } from "../../../../../backend/src/homepage/definitions";
import { heroSettingsSchema } from "@/components/hero/hero-content";
import type { PublicHeroSlide } from "../../../../../backend/src/homepage/contracts";
import type { HeroDraft } from "./block-editors";
const time = z.string().datetime(),
  id = z.string().uuid();
const image = z
  .object({
    url: z
      .string()
      .refine(
        (value) =>
          value.startsWith("/") && heroSlideInputSchema.shape.imageDesktop.safeParse(value).success,
      ),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
  })
  .strict()
  .refine((value) => value.width * value.height <= 16000000);
const metadata = z.object({
  id,
  revision: z.number().int().nonnegative(),
  archivedAt: time.nullable(),
  createdAt: time,
  updatedAt: time,
  desktop: image,
  tablet: image.nullable(),
  mobile: image.nullable(),
});
const slide = z.custom<PublicHeroSlide>((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { id, revision, archivedAt, createdAt, updatedAt, desktop, tablet, mobile, ...input } =
    value as Record<string, unknown>;
  return (
    heroSlideInputSchema.safeParse(input).success &&
    metadata.safeParse({ id, revision, archivedAt, createdAt, updatedAt, desktop, tablet, mobile })
      .success
  );
});
export const heroDraftSchema = z
  .object({
    locale: z.enum(["vi", "en"]),
    block: z
      .object({
        id,
        pageKey: z.literal("/"),
        blockType: z.literal("hero_slider"),
        position: z.number().int().nonnegative(),
        enabled: z.boolean(),
        settings: heroSettingsSchema,
        revision: z.number().int().nonnegative(),
        createdAt: time,
        updatedAt: time,
        slides: z.array(slide).max(50),
      })
      .strict(),
  })
  .strict()
  .refine((draft) => draft.block.slides.every((slide) => slide.blockId === draft.block.id));
const envelope = z
  .object({
    type: z.literal("HERO_PREVIEW"),
    version: z.literal(1),
    nonce: id,
    sequence: z.number().int().positive(),
    payload: heroDraftSchema,
  })
  .strict();
const ready = z
  .object({ type: z.literal("HERO_PREVIEW_READY"), version: z.literal(1), nonce: id })
  .strict();
const ping = ready.extend({ type: z.literal("HERO_PREVIEW_PING") });
const size = ready.extend({
  type: z.literal("HERO_PREVIEW_SIZE"),
  sequence: z.number().int().positive(),
  height: z.number().int().min(1).max(8192),
});
export function acceptSize(
  event: Message,
  source: unknown,
  origin: string,
  nonce: string,
  sequence: number,
) {
  if (!bound(event, source, origin)) return null;
  const value = size.safeParse(event.data);
  return value.success && value.data.nonce === nonce && value.data.sequence === sequence
    ? value.data
    : null;
}
export function acceptPing(event: Message, source: unknown, origin: string, nonce: string) {
  const value = ping.safeParse(event.data);
  return bound(event, source, origin) && value.success && value.data.nonce === nonce;
}
type Message = { origin: string; source: unknown; data: unknown };
export function previewMessage(payload: HeroDraft, nonce: string, sequence: number) {
  return { type: "HERO_PREVIEW" as const, version: 1 as const, nonce, sequence, payload };
}
function bound(event: Message, source: unknown, origin: string) {
  return Boolean(source) && event.source === source && event.origin === origin;
}
export function acceptReady(event: Message, source: unknown, origin: string, nonce: string) {
  if (!bound(event, source, origin)) return false;
  const value = ready.safeParse(event.data);
  return value.success && value.data.nonce === nonce;
}
export function acceptPreview(
  event: Message,
  source: unknown,
  origin: string,
  nonce: string,
  lastSequence: number,
) {
  if (!bound(event, source, origin)) return null;
  try {
    if (JSON.stringify(event.data).length > 2097152) return null;
  } catch {
    return null;
  }
  const value = envelope.safeParse(event.data);
  return value.success && value.data.nonce === nonce && value.data.sequence > lastSequence
    ? value.data
    : null;
}
