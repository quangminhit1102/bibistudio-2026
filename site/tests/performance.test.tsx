import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { LazyImage } from "@/components/ui/lazy-image";
import { ProductGallery } from "@/components/product-gallery";
import { HeroSlides } from "@/components/brand/hero-slides";

vi.mock("@/lib/responsive-manifest", () => ({
  default: {
    "/catalogue/test.webp": {
      width: 1200,
      height: 800,
      variants: [
        { format: "avif", width: 480, url: "/assets/responsive/test.avif" },
        { format: "webp", width: 480, url: "/assets/responsive/test.webp" },
      ],
    },
  },
}));

describe("responsive delivery", () => {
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
