import { createRef } from "react";
import { execFileSync } from "node:child_process";
import { act, fireEvent, render as renderTree, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ResponsiveImage, ResponsiveImages } from "@/components/ui/responsive-image";
import { LazyImage } from "@/components/ui/lazy-image";
import { ProductGallery } from "@/components/product-gallery";
import { HeroSlides } from "@/components/brand/hero-slides";
import { decodeResponsiveImages } from "@/lib/responsive-image-data";
import { collections } from "@/data/catalogue";

const manifest = {
  "/catalogue/test.webp": {
    width: 1200,
    height: 800,
    variants: [
      { format: "avif", width: 480, url: "/assets/responsive/test.avif" },
      { format: "webp", width: 480, url: "/assets/responsive/test.webp" },
    ],
  },
};

function render(element: ReactNode) {
  return renderTree(
    <ResponsiveImages.Provider value={manifest}>{element}</ResponsiveImages.Provider>,
  );
}

describe("responsive delivery", () => {
  it("promotes only opted-in critical images without changing classes or below-fold hints", () => {
    const { container } = render(
      <>
        <ResponsiveImage
          src="/catalogue/test.webp"
          sizes="100vw"
          delivery="card"
          critical
          className="same"
          alt="Critical"
        />
        <ResponsiveImage
          src="/catalogue/test.webp"
          sizes="100vw"
          loading="lazy"
          className="same"
          alt="Below"
        />
      </>,
    );
    expect(screen.getByAltText("Critical").getAttribute("loading")).toBe("eager");
    expect(screen.getByAltText("Critical").getAttribute("fetchpriority")).toBe("high");
    expect(screen.getByAltText("Below").getAttribute("loading")).toBe("lazy");
    expect(screen.getByAltText("Below").getAttribute("fetchpriority")).toBeNull();
    expect(screen.getByAltText("Critical").className).toBe(screen.getByAltText("Below").className);
    expect(container.querySelector("source")?.type).toBe("image/avif");
  });
  it("includes indirect collection covers in home and collection-detail scopes", () => {
    const performance = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          'import config from "./site/performance.config.ts";console.log(JSON.stringify(config))',
        ],
        { encoding: "utf8" },
      ),
    );
    const scopes = performance.scopes as Record<string, string[]>;
    for (const slug of ["motivation", "greeting-cards", "pressed-flower-cards"]) {
      const collection = collections.find((entry) => entry.slug === slug)!;
      const source = `public${collection.image}`;
      expect(performance.images).toContain(source);
      expect(scopes.home).toContain(source);
      expect(scopes[`collection:${slug}`]).toContain(source);
      const index = collections.indexOf(collection);
      const previous = collections[(index + collections.length - 1) % collections.length];
      expect(scopes[`collection:${previous.slug}`]).toContain(source);
    }
  });
  it("decodes compact hashes with bounded, deduplicated widths and the configured base", () => {
    const image = { w: 600, h: 400, a: ["small", "native"], v: ["small-webp", "native-webp"] };
    const decoded = decodeResponsiveImages(
      {
        "public/catalogue/test.webp": image,
        "site/assets/test.jpg": image,
      },
      [768, 480, 480, 1920],
      "/preview/",
      { "site/assets/test.jpg": "/preview/assets/test-hash.jpg" },
    );
    expect(decoded["/preview/catalogue/test.webp"].variants).toEqual([
      { format: "avif", width: 480, url: "/preview/assets/responsive/small.avif" },
      { format: "avif", width: 600, url: "/preview/assets/responsive/native.avif" },
      { format: "webp", width: 480, url: "/preview/assets/responsive/small-webp.webp" },
      { format: "webp", width: 600, url: "/preview/assets/responsive/native-webp.webp" },
    ]);
    expect(decoded["/preview/assets/test-hash.jpg"]).toEqual(
      decoded["/preview/catalogue/test.webp"],
    );
    expect(decodeResponsiveImages({}, [480], "/", {})).toEqual({});
  });

  it("keeps unrelated routes manifest-free and isolates nested scopes", () => {
    const { container } = renderTree(
      <>
        <ResponsiveImage src="/catalogue/test.webp" alt="Outside" sizes="100vw" />
        <ResponsiveImages.Provider value={manifest}>
          <ResponsiveImage src="/catalogue/test.webp" alt="Inside" sizes="100vw" />
          <ResponsiveImages.Provider value={{}}>
            <ResponsiveImage src="/catalogue/test.webp" alt="Nested" sizes="100vw" />
          </ResponsiveImages.Provider>
        </ResponsiveImages.Provider>
      </>,
    );
    expect(container.querySelectorAll("picture").length).toBe(1);
    expect(screen.getByAltText("Inside").parentElement?.tagName).toBe("PICTURE");
    expect(screen.getByAltText("Outside").parentElement?.tagName).not.toBe("PICTURE");
    expect(screen.getByAltText("Nested").parentElement?.tagName).not.toBe("PICTURE");
  });
  it("accounts for the full decoded width behind object-cover crops", () => {
    const { container } = render(
      <ResponsiveImage
        src="/catalogue/test.webp"
        alt="Cropped"
        sizes="(min-width: 768px) 50vw, 100vw"
        coverRatio="4/5"
      />,
    );
    expect(container.querySelector("source")?.sizes).toBe(
      "(min-width: 768px) calc((50vw) * 1.875), calc((100vw) * 1.875)",
    );
  });

  it("preserves the image target, attributes, ref and callbacks without a new layout box", () => {
    const ref = createRef<HTMLImageElement>();
    const onLoad = vi.fn();
    const { container } = render(
      <ResponsiveImage
        ref={ref}
        src="/catalogue/test.webp"
        alt="Original alt"
        loading="lazy"
        width={300}
        height={200}
        className="animate-unveil object-cover"
        sizes="(min-width: 768px) 50vw, 100vw"
        onLoad={onLoad}
      />,
    );
    const image = screen.getByAltText("Original alt");
    expect(image.getAttribute("src")).toBe("/catalogue/test.webp");
    expect(image.getAttribute("loading")).toBe("lazy");
    expect(image.getAttribute("width")).toBe("300");
    expect(image.getAttribute("height")).toBe("200");
    expect(image.className).toBe("animate-unveil object-cover");
    expect(ref.current).toBe(image);
    expect(container.querySelector("picture")?.style.display).toBe("contents");
    expect([...container.querySelectorAll("source")].map((s) => s.type)).toEqual([
      "image/avif",
      "image/webp",
    ]);
    expect(container.querySelector("source")?.getAttribute("sizes")).toBe(
      "(min-width: 768px) 50vw, 100vw",
    );
    fireEvent.load(image);
    expect(onLoad).toHaveBeenCalledOnce();
  });

  it("leaves unknown API media untouched", () => {
    const { container } = render(
      <ResponsiveImage src="/api/media/unknown" alt="Media" sizes="100vw" />,
    );
    expect(container.querySelector("picture")).toBeNull();
    expect(screen.getByAltText("Media").getAttribute("src")).toBe("/api/media/unknown");
  });

  it("falls back without a source or explicit sizes", () => {
    const { container } = render(
      <>
        <ResponsiveImage alt="Empty" />
        <ResponsiveImage src="/catalogue/test.webp" alt="Unsized" />
      </>,
    );
    expect(container.querySelector("picture")).toBeNull();
    expect(screen.getByAltText("Empty").getAttribute("src")).toBeNull();
    expect(screen.getByAltText("Unsized").getAttribute("src")).toBe("/catalogue/test.webp");
  });

  it("retains LazyImage's loading, priority and loaded-state behavior", () => {
    render(<LazyImage src="/catalogue/test.webp" alt="Lazy" priority sizes="100vw" />);
    const image = screen.getByAltText("Lazy");
    expect(image.getAttribute("loading")).toBe("eager");
    expect(image.getAttribute("fetchpriority")).toBe("high");
    fireEvent.load(image);
    expect(image.classList.contains("opacity-100")).toBe(true);
    expect(image.parentElement?.tagName).toBe("PICTURE");
  });

  it("keeps full-resolution gallery and magnifier sources", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const { container } = render(
      <ProductGallery
        images={["/catalogue/test.webp"]}
        alt="Gallery"
        transitionName="test-gallery"
      />,
    );
    const image = screen.getAllByAltText("Gallery")[0];
    expect(image.getAttribute("src")).toBe("/catalogue/test.webp");
    expect(container.querySelector(".cursor-zoom-in picture")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("preserves hero image targets, loading and the 5500ms slide timer", () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    try {
      const { container } = render(
        <HeroSlides
          slides={[
            { src: "/catalogue/test.webp", alt: "First" },
            { src: "/api/media/second", alt: "Second" },
          ]}
        />,
      );
      const images = container.querySelectorAll("img");
      expect(images[0].getAttribute("loading")).toBe("eager");
      expect(images[1].getAttribute("loading")).toBe("lazy");
      expect(images[0].classList.contains("absolute")).toBe(true);
      expect(images[0].classList.contains("duration-[1800ms]")).toBe(true);
      expect(container.querySelector("picture")?.style.display).toBe("contents");
      act(() => vi.advanceTimersByTime(5499));
      expect(images[0].getAttribute("aria-hidden")).toBe("false");
      act(() => vi.advanceTimersByTime(1));
      expect(images[1].getAttribute("aria-hidden")).toBe("false");
      fireEvent.click(screen.getByLabelText(/2/));
      expect(images[1].getAttribute("aria-hidden")).toBe("false");
      fireEvent.click(screen.getByLabelText(/1/));
      expect(images[0].getAttribute("aria-hidden")).toBe("false");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
