import { describe, it, expect, vi, afterEach } from "vitest";
import {
  findPublicPost,
  findPublicProduct,
  pickSource,
  getPublicPosts,
  getPublicProducts,
  getPublicCategories,
  getPublicCollections,
  getPublicBlogReadiness,
} from "./content-api";

describe("content-api", () => {
  const emptyEnglish = {
    title_en: "",
    excerpt_en: "",
    seo_title_en: "",
    seo_description_en: "",
    category_name_en: "",
    en_content_available: false,
  };
  it("preserves translated fields and readiness, strips list bodies and normalizes content category English", async () => {
    const english = {
      title_en: "English",
      excerpt_en: "Summary",
      seo_title_en: "SEO",
      seo_description_en: "Description",
      category_name_en: "Inspiration",
      en_content_available: true,
    };
    const row = {
      slug: "story",
      title: "VI",
      ...english,
      content_en: JSON.stringify({ format: "html-v1", html: "<p>A story.</p>" }),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) =>
        Promise.resolve(reply(200, "application/json", path === "/api/public/posts" ? [row] : row)),
      ),
    );
    expect(await findPublicPost("story")).toEqual({ status: "found", value: row });
    expect(await getPublicPosts()).toEqual([{ slug: "story", title: "VI", ...english }]);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          reply(200, "application/json", [
            { name: "VI", name_en: "English" },
            { name: "VI" },
            { name: "VI", name_en: 3 },
          ]),
        ),
    );
    expect(await getPublicCategories("content")).toEqual([
      { name: "VI", name_en: "English" },
      { name: "VI", name_en: "" },
      { name: "VI", name_en: "" },
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(200, "application/json", [])));
    expect(await getPublicPosts()).toEqual([]);
  });
  it("normalizes legacy and malformed post English consistently for list and detail", async () => {
    for (const fields of [
      {},
      { title_en: 3, content_en: [], en_content_available: true },
      { title_en: "English", content_en: "bad JSON", en_content_available: true },
    ]) {
      const row = { slug: "story", title: "VI", ...fields };
      vi.stubGlobal(
        "fetch",
        vi.fn((path: string) =>
          Promise.resolve(
            reply(200, "application/json", path === "/api/public/posts" ? [row] : row),
          ),
        ),
      );
      const detail = await findPublicPost("story");
      expect(detail.status).toBe("found");
      if (detail.status === "found") {
        expect(detail.value.content_en).toBe(
          typeof fields.content_en === "string" ? fields.content_en : "",
        );
        expect(detail.value.en_content_available).toBe(false);
      }
      const list = await getPublicPosts();
      expect(list?.[0].en_content_available).toBe(false);
      expect(list?.[0]).not.toHaveProperty("content_en");
    }
    for (const body of [null, 3, "bad"]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(200, "application/json", body)));
      expect(await getPublicPosts()).toBeNull();
      expect(await findPublicPost("story")).toEqual({ status: "unavailable" });
    }
  });
  it("reads strict boolean blog readiness without treating errors as a missing article", async () => {
    for (const value of [true, false]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(reply(200, "application/json", { enContentAvailable: value })),
      );
      expect(await getPublicBlogReadiness()).toEqual({ enContentAvailable: value });
      expect(fetch).toHaveBeenCalledWith("/api/public/blog-readiness");
    }
    for (const payload of [{}, { enContentAvailable: "true" }, null]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(200, "application/json", payload)));
      expect(await getPublicBlogReadiness()).toBeNull();
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await getPublicBlogReadiness()).toBeNull();
  });
  it.each([
    [{}, { seo_title_en: "", seo_description_en: "", short_description_en: null }],
    [
      { seo_title_en: "", seo_description_en: "", short_description_en: "" },
      { seo_title_en: "", seo_description_en: "", short_description_en: "" },
    ],
    [
      {
        seo_title_en: "EN title",
        seo_description_en: "EN description",
        short_description_en: "Short EN",
      },
      {
        seo_title_en: "EN title",
        seo_description_en: "EN description",
        short_description_en: "Short EN",
      },
    ],
  ])(
    "normalizes new public EN fields consistently without VI fallback: %j",
    async (fields, expected) => {
      const product = {
        slug: "p",
        name: { vi: "Tên VI", en: "" },
        seo_title: "SEO VI",
        short_description: "Ngắn VI",
        ...fields,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn((path: string) =>
          Promise.resolve(
            reply(200, "application/json", path === "/api/public/products" ? [product] : product),
          ),
        ),
      );
      expect(await getPublicProducts()).toEqual([{ ...product, ...expected }]);
      expect(await findPublicProduct("p")).toEqual({
        status: "found",
        value: { ...product, ...expected },
      });
    },
  );

  it("keeps empty lists empty and malformed product responses unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(200, "application/json", [])));
    expect(await getPublicProducts()).toEqual([]);
    for (const body of [null, "bad", 3]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(200, "application/json", body)));
      expect(await getPublicProducts()).toBeNull();
      expect(await findPublicProduct("p")).toEqual({ status: "unavailable" });
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  const reply = (status: number, contentType: string, body: unknown = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": contentType }),
    json: async () => body,
  });

  it("reports the API as unavailable when fetch is missing", async () => {
    vi.stubGlobal("fetch", undefined);
    expect(await findPublicPost("hello-world")).toEqual({ status: "unavailable" });
    expect(await getPublicPosts()).toBeNull();
  });

  it("reports the API as unavailable when the request rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await findPublicProduct("hello-world")).toEqual({ status: "unavailable" });
    expect(await getPublicProducts()).toBeNull();
  });

  it("treats the API's own 404 as removed content", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(reply(404, "application/json; charset=utf-8")),
    );
    expect(await findPublicPost("missing")).toEqual({ status: "missing" });
    expect(await findPublicProduct("missing")).toEqual({ status: "missing" });
    expect(await getPublicCollections()).toBeNull();
  });

  it("does not read a host error page or a server error as removed content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(404, "text/html")));
    expect(await findPublicPost("hello-world")).toEqual({ status: "unavailable" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(503, "application/json")));
    expect(await findPublicProduct("hello-world")).toEqual({ status: "unavailable" });
  });

  it("returns the parsed payload on success and lets the browser cache it", async () => {
    const payload = {
      slug: "hello-world",
      title: "Hello",
      seo_title: "SEO",
      seo_description: "Desc",
    };
    const fetchMock = vi.fn().mockResolvedValue(reply(200, "application/json", payload));
    vi.stubGlobal("fetch", fetchMock);
    expect(await findPublicPost("hello-world")).toEqual({
      status: "found",
      value: { ...payload, ...emptyEnglish, content_en: "" },
    });
    expect(fetchMock.mock.calls).toEqual([["/api/public/posts/hello-world"]]);
  });

  it("never brings removed content back from the bundled copy", () => {
    const bundled = vi.fn(() => "bundled");
    expect(pickSource({ status: "missing" }, bundled)).toBeNull();
    expect(bundled).not.toHaveBeenCalled();
  });

  it("prefers the API and uses the bundled copy only while the API is unavailable", () => {
    const bundled = vi.fn(() => "bundled");
    expect(pickSource({ status: "found", value: "live" }, bundled)).toEqual({
      from: "api",
      value: "live",
    });
    expect(bundled).not.toHaveBeenCalled();
    expect(pickSource({ status: "unavailable" }, bundled)).toEqual({
      from: "bundle",
      value: "bundled",
    });
    expect(pickSource({ status: "unavailable" }, () => undefined)).toBeNull();
  });

  it("requests the list endpoints and returns parsed arrays", async () => {
    const posts = [{ slug: "a", title: "A" }];
    const products = [{ slug: "p", name: { vi: "Sản phẩm", en: "Product" } }];
    const categories = [{ name: "Sổ tay", slug: "notebooks", parent_id: null, position: 0 }];
    const collections = [{ slug: "motivation", name: "Motivation", tagline: "Tagline" }];
    const fetchMock = vi.fn((url: string) => {
      let json: unknown;
      if (url === "/api/public/posts") json = posts;
      else if (url === "/api/public/products") json = products;
      else if (url === "/api/public/categories?scope=product") json = categories;
      else if (url === "/api/public/categories?scope=content") json = categories;
      else if (url === "/api/public/collections") json = collections;
      else json = [];
      return Promise.resolve(reply(200, "application/json", json));
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await getPublicPosts()).toEqual(posts.map((post) => ({ ...post, ...emptyEnglish })));
    expect(await getPublicProducts()).toEqual(
      products.map((product) => ({
        ...product,
        seo_title_en: "",
        seo_description_en: "",
        short_description_en: null,
      })),
    );
    expect(await getPublicCategories()).toEqual(categories);
    expect(await getPublicCategories("content")).toEqual(
      categories.map((cat) => ({ ...cat, name_en: "" })),
    );
    expect(await getPublicCollections()).toEqual(collections);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/public/posts",
      "/api/public/products",
      "/api/public/categories?scope=product",
      "/api/public/categories?scope=content",
      "/api/public/collections",
    ]);
  });
});
