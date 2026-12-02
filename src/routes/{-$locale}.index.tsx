import { i18nFor, translatorFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { getAllProducts, type Product } from "@/data/catalogue";
import { loadTaxonomy } from "@/lib/catalogue-taxonomy";
import { getPublicProducts } from "@/lib/content-api";
import { toPublicProduct } from "@/lib/content-adapter";
import { withFoundationRouteNoindex, staticHead } from "@/lib/seo";
import HomePage from "@/platform/pages/home";

export const Route = createFileRoute("/{-$locale}/")({
  loader: async () => {
    const [api] = await Promise.all([getPublicProducts(), loadTaxonomy()]);
    return { products: api ? api.map(toPublicProduct) : getAllProducts() };
  },
  head: ({ match: { context } }) =>
    withFoundationRouteNoindex(
      staticHead("/", undefined, undefined, undefined, translatorFor(i18nFor(context))),
      context.locale,
    ),
  component: Home,
});

function Home() {
  const { products }: { products: Product[] } = Route.useLoaderData();
  return <HomePage products={products} />;
}
