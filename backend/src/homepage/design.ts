import { z } from "zod/v4";

export const heroFontKeys = ["sans", "display"] as const;
export const designPlaces = ["tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br"] as const;
export const designSizes = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl"] as const;
const color = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
const align = z.enum(["left", "center", "right"]);
const size = z.enum(designSizes);
export const designStyleSchema = z
  .object({
    font: z.enum(heroFontKeys),
    size,
    weight: z.union([
      z.literal(400),
      z.literal(500),
      z.literal(600),
      z.literal(700),
      z.literal(800),
    ]),
    color,
    uppercase: z.boolean(),
    tracking: z.enum(["tight", "normal", "wide"]),
    align,
    variant: z.enum(["solid", "outline", "ghost", "link"]).optional(),
    bg: color.optional(),
    fg: color.optional(),
    radius: z.enum(["none", "sm", "full"]).optional(),
  })
  .strict();
const element = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  visible: z.boolean(),
  place: z.enum(designPlaces),
  mobile: z
    .object({
      place: z.enum(designPlaces).optional(),
      visible: z.boolean().optional(),
      size: size.optional(),
      align: align.optional(),
    })
    .strict()
    .optional(),
  style: designStyleSchema,
});
export const designElementSchema = z.union([
  element
    .extend({ type: z.enum(["title", "subtitle", "description", "primary", "secondary"]) })
    .strict(),
  element
    .extend({
      type: z.enum(["text", "badge"]),
      text: z.string().max(300).default(""),
      textEn: z.string().max(300).default(""),
    })
    .strict(),
]);
export const heroDesignSchema = z
  .object({
    v: z.literal(1),
    overlay: z.object({ color, opacity: z.number().finite().min(0).max(0.8) }).strict(),
    contentWidth: z.enum(["sm", "md", "lg", "full"]),
    padding: z.enum(["sm", "md", "lg"]),
    elements: z
      .array(designElementSchema)
      .max(12)
      .refine(
        (items) => new Set(items.map((item) => item.id)).size === items.length,
        "Duplicate element IDs",
      ),
  })
  .strict();
export type HeroDesign = z.infer<typeof heroDesignSchema>;
export type DesignElement = z.infer<typeof designElementSchema>;
export function defaultHeroDesign(): HeroDesign {
  return {
    v: 1,
    overlay: { color: "#000000", opacity: 0.35 },
    contentWidth: "md",
    padding: "md",
    elements: (["subtitle", "title", "description", "primary", "secondary"] as const).map(
      (type) => ({
        id: type,
        type,
        visible: true,
        place: "ml",
        style: {
          font: type === "title" ? "display" : "sans",
          size: type === "title" ? "4xl" : "base",
          weight: 400,
          color: "#ffffff",
          uppercase: false,
          tracking: "normal",
          align: "left",
          ...(type === "primary" || type === "secondary"
            ? ({
                variant: type === "primary" ? "solid" : "outline",
                bg: "#ffffff",
                fg: type === "primary" ? "#111111" : "#ffffff",
                radius: "sm",
              } as const)
            : {}),
        },
      }),
    ),
  };
}
