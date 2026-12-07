import type { HeroLayout } from "../../../../../backend/src/homepage/contracts";
export function HeroLayoutThumbnail({ layout }: { layout: HeroLayout }) {
  const centered = layout === "center",
    overlay = layout === "fullwidth",
    editorial = layout === "editorial";
  return (
    <svg
      data-hero-thumbnail={layout}
      aria-hidden="true"
      viewBox="0 0 240 120"
      style={{ width: "100%", height: 120, background: "var(--a-hover)", borderRadius: 8 }}
    >
      <rect
        x={overlay ? 6 : centered ? 40 : editorial ? 122 : 126}
        y={centered ? 65 : 8}
        width={overlay ? 228 : centered ? 160 : 106}
        height={centered ? 48 : 104}
        rx={layout === "showcase" ? 16 : 3}
        fill="currentColor"
        opacity=".18"
      />
      {[0, 1, 2].map((n) => (
        <rect
          key={n}
          x={centered ? 75 : 16}
          y={(centered ? 16 : editorial ? 10 : 35) + n * 12}
          width={n === 0 ? 90 : 65}
          height={editorial && n === 0 ? 10 : 5}
          rx={2}
          fill="currentColor"
          opacity={n === 0 ? 0.8 : 0.4}
        />
      ))}
      <rect
        x={centered ? 95 : 16}
        y={centered ? 51 : 88}
        width={45}
        height={10}
        rx={3}
        fill="currentColor"
      />
    </svg>
  );
}
