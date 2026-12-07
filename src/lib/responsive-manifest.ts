export type ResponsiveImageRecord = {
  original?: string;
  width: number;
  height: number;
  variants: { format: string; width: number; url: string }[];
};

export default {} as Record<string, ResponsiveImageRecord>;

export async function loadResponsiveImages(
  _key: string,
): Promise<Record<string, ResponsiveImageRecord>> {
  return {};
}
