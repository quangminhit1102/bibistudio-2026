export type ImageSizing = {
  sizes: string;
  coverRatio?: string | number;
  ratios?: Record<string, number>;
};

export function imageSizes(policy: ImageSizing, image: { width: number; height: number }): string {
  let slots = policy.sizes.replace(/\{(\w+)\}/g, (_, key: string) =>
    String((image.width / image.height) * (policy.ratios?.[key] ?? 1)),
  );
  if (policy.coverRatio) {
    const [width, height = 1] = String(policy.coverRatio).split("/").map(Number);
    const factor = Math.max(1, image.width / image.height / (width / height));
    if (factor > 1 && Number.isFinite(factor))
      slots = slots
        .split(",")
        .map((slot) => {
          const split = slot.trim().startsWith("(") ? slot.indexOf(")") + 1 : 0;
          return `${slot.slice(0, split).trim()} calc((${slot.slice(split).trim()}) * ${factor})`.trim();
        })
        .join(", ");
  }
  return slots;
}
