import { FileText, Folder, Image, Plus } from "lucide-react";
import type { AdminModule } from "../modules";

export const contentModule: AdminModule = {
  id: "content",
  resource: "content",
  additionalResources: ["hero"],
  paths: ["/admin/content", "/admin/homepage"],
  items: [
    {
      group: "content",
      label: "Hero Slider",
      path: "/admin/homepage/hero",
      resource: "hero",
      icon: Image,
    },
    {
      group: "content",
      label: "Bố cục Hero",
      path: "/admin/homepage/hero/layout",
      resource: "hero",
      action: "design",
      icon: Image,
    },
    {
      group: "content",
      label: "Bài viết",
      path: "/admin/content/posts",
      resource: "content",
      icon: FileText,
    },
    {
      group: "content",
      label: "Viết bài mới",
      path: "/admin/content/posts/create",
      resource: "content",
      action: "create",
      icon: Plus,
    },
    {
      group: "content",
      label: "Chuyên mục",
      path: "/admin/content/categories",
      resource: "content",
      icon: Folder,
    },
    {
      group: "content",
      label: "Thư viện ảnh",
      path: "/admin/content/media",
      resource: "content",
      icon: Image,
    },
  ],
};
