export type ResponsiveImageRecord = {
  width: number;
  height: number;
  variants: { format: string; width: number; url: string }[];
};

export default {} as Record<string, ResponsiveImageRecord>;
