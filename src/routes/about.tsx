import { createFileRoute } from "@tanstack/react-router";
import { staticHead } from "@/lib/seo";
import AboutPage from "@/platform/pages/about";

export const Route = createFileRoute("/about")({
  head: () => staticHead("/about"),
  component: AboutPage,
});
