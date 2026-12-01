declare module "@/lib/responsive-manifest?scope=*" {
  import type { ResponsiveImageRecord } from "@/lib/responsive-manifest";
  const manifest: Record<string, ResponsiveImageRecord>;
  export default manifest;
}

declare module "@/lib/responsive-manifest?lazy-scope=*" {
  import type { ResponsiveImageRecord } from "@/lib/responsive-manifest";
  export function loadResponsiveImages(key: string): Promise<Record<string, ResponsiveImageRecord>>;
}
