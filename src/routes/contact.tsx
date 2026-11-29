import { createFileRoute } from "@tanstack/react-router";
import { staticHead } from "@/lib/seo";
import ContactPage from "@/platform/pages/contact";

export const Route = createFileRoute("/contact")({
  head: () => staticHead("/contact"),
  component: ContactPage,
});
