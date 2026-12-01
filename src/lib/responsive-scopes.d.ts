declare module "@/lib/responsive-manifest?scope=*" {
  import type { ResponsiveImageRecord } from "@/lib/responsive-manifest";
  const manifest: Record<string, ResponsiveImageRecord>;
  export default manifest;
}
