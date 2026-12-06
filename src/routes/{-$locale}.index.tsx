import { seoContextFor } from "@/lib/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { getAllProducts, type Product } from "@/data/catalogue";
import { loadTaxonomy } from "@/lib/catalogue-taxonomy";
import { getPublicProducts } from "@/lib/content-api";
import { toPublicProduct } from "@/lib/content-adapter";
import { staticHead } from "@/lib/seo";
import HomePage from "@/platform/pages/home";
import { getPublicHomepage } from "@/lib/homepage-api";

export const Route = createFileRoute("/{-$locale}/")({
  loader: async () => {
    const [api, , homepage] = await Promise.all([
      getPublicProducts(),
      loadTaxonomy(),
      getPublicHomepage(),
    ]);
    return { products: api ? api.map(toPublicProduct) : getAllProducts(), homepage };
  },
  head: ({ match: { context } }) => staticHead(seoContextFor(context), "/"),
  component: Home,
});

function Home() {
  const {
    products,
    homepage,
  }: { products: Product[]; homepage: Awaited<ReturnType<typeof getPublicHomepage>> } =
    Route.useLoaderData();
  return <HomePage products={products} homepage={homepage} />;
}
