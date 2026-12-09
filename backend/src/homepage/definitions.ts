import { z } from "zod/v4";
import { heroDesignSchema } from "./design";
import { HERO_DESCRIPTION_MAX_LENGTH } from "./contracts";
import type { HeroSettings, HeroSlideDto, HeroSlideInput, HeroStatus } from "./contracts";

export const HOME_HERO_BLOCK_ID = "00000000-0000-4000-8000-000000000001";
export const HOME_PAGE_KEY = "/";
export const HERO_BLOCK_TYPE = "hero_slider";

export const heroDefaults: Readonly<HeroSettings> = Object.freeze({
  layout: "split",
  arrows: true,
  dots: true,
  autoplay: true,
  delayMs: 5000,
  effect: "fade",
  alignH: "left",
  alignV: "center",
});

export const heroSettingsSchema = z
  .object({
    layout: z
      .enum(["split", "fullwidth", "center", "showcase", "editorial", "classic", "custom"])
      .default(heroDefaults.layout),
    arrows: z.boolean().default(heroDefaults.arrows),
    dots: z.boolean().default(heroDefaults.dots),
    autoplay: z.boolean().default(heroDefaults.autoplay),
    delayMs: z.number().int().min(2000).max(15000).optional(),
    effect: z.enum(["fade", "slide", "zoom", "parallax"]).default(heroDefaults.effect),
    alignH: z.enum(["left", "center", "right"]).default(heroDefaults.alignH),
    alignV: z.enum(["top", "center", "bottom"]).default(heroDefaults.alignV),
  })
  .strict()
  .transform((settings) => ({
    ...settings,
    delayMs: settings.delayMs ?? (settings.layout === "classic" ? 5500 : 5000),
  })) satisfies z.ZodType<HeroSettings>;

const unsafeCharacters = /[\\\s\p{C}\p{Z}]/u;
const uuid = z.uuid();
function safeMediaPath(value: string): boolean {
  try {
    const decoded = decodeURIComponent(value);
    return [value, decoded].every(
      (path) =>
        path.startsWith("/") &&
        !path.startsWith("//") &&
        !unsafeCharacters.test(path) &&
        !/[?#]/.test(path) &&
        !path.split("/").some((part) => part === "." || part === ".."),
    );
  } catch {
    return false;
  }
}
function safeHref(value: string): boolean {
  if (unsafeCharacters.test(value)) return false;
  if (value === "" || value.startsWith("#")) return true;
  if (value.startsWith("/")) return !value.startsWith("//");
  if (!/^https?:\/\//i.test(value)) return false;
  if (
    value
      .replace(/^https?:\/\//i, "")
      .split(/[/?#]/, 1)[0]
      .includes("@")
  )
    return false;
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

const text = (max: number) => z.string().max(max).default("");
const label = z.string().trim().max(120).default("");
const href = z.string().max(2048).refine(safeHref, "Unsafe hero URL").default("");
const media = z
  .string()
  .max(2048)
  .refine(
    (value) => uuid.safeParse(value).success || safeMediaPath(value),
    "Invalid hero image reference",
  );
const date = z.iso.datetime().nullable().default(null);
const focal = z.number().finite().min(0).max(100).default(50);

export const heroSlideInputSchema = z
  .object({
    blockId: uuid,
    design: heroDesignSchema.nullable().default(null),
    position: z.number().int().nonnegative().default(0),
    active: z.boolean().default(false),
    title: z.string().trim().min(1).max(255),
    titleEn: text(255),
    subtitle: text(1000),
    subtitleEn: text(1000),
    description: text(HERO_DESCRIPTION_MAX_LENGTH),
    descriptionEn: text(HERO_DESCRIPTION_MAX_LENGTH),
    primaryText: label,
    primaryTextEn: label,
    primaryUrl: href,
    secondaryText: label,
    secondaryTextEn: label,
    secondaryUrl: href,
    imageDesktop: media,
    imageTablet: media.nullable().default(null),
    imageMobile: media.nullable().default(null),
    alt: text(1000),
    altEn: text(1000),
    imageTitle: text(255),
    imageTitleEn: text(255),
    trackingKey: z.preprocess(
      (value) => (value === "" ? null : value),
      z
        .string()
        .regex(/^[A-Za-z0-9_.:-]{1,128}$/)
        .nullable()
        .default(null),
    ),
    focalX: focal,
    focalY: focal,
    publishAt: date,
    expireAt: date,
  })
  .strict()
  .superRefine((slide, ctx) => {
    for (const prefix of ["primary", "secondary"] as const) {
      const label = slide[`${prefix}Text`].trim(),
        url = slide[`${prefix}Url`];
      if (Boolean(label) !== Boolean(url) || (slide[`${prefix}TextEn`].trim() && !url))
        ctx.addIssue({
          code: "custom",
          path: [`${prefix}Url`],
          message: "CTA label and URL are required together",
        });
    }
    if (
      slide.publishAt !== null &&
      slide.expireAt !== null &&
      Date.parse(slide.publishAt) >= Date.parse(slide.expireAt)
    )
      ctx.addIssue({
        code: "custom",
        path: ["expireAt"],
        message: "Expiry must follow publication",
      });
  }) satisfies z.ZodType<HeroSlideInput>;

export const blockDefinitions = Object.freeze({
  [HERO_BLOCK_TYPE]: Object.freeze({ settingsSchema: heroSettingsSchema, defaults: heroDefaults }),
});

type Lifecycle = Pick<HeroSlideDto, "active" | "archivedAt" | "publishAt" | "expireAt">;
function clockTime(now: Date): number {
  const value = now.getTime();
  if (!Number.isFinite(value)) throw new RangeError("Invalid hero clock");
  return value;
}
export function heroStatus(slide: Lifecycle, now: Date): HeroStatus {
  const time = clockTime(now);
  if (slide.archivedAt !== null) return "archived";
  if (!slide.active) return "inactive";
  if (slide.expireAt !== null && time >= Date.parse(slide.expireAt)) return "expired";
  if (slide.publishAt !== null && Date.parse(slide.publishAt) > time) return "scheduled";
  return "active";
}
export function effectiveSlide(slide: Lifecycle, now: Date): boolean {
  const time = clockTime(now);
  return (
    slide.active &&
    slide.archivedAt === null &&
    (slide.publishAt === null || Date.parse(slide.publishAt) <= time) &&
    (slide.expireAt === null || time < Date.parse(slide.expireAt))
  );
}
