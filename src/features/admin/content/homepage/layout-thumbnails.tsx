import type { HeroLayout } from "../../../../../backend/src/homepage/contracts";
export function HeroLayoutThumbnail({ layout }: { layout: HeroLayout }) {
  const centered = layout === "center",
    overlay = layout === "fullwidth" || layout === "custom",
    editorial = layout === "editorial",
    classic = layout === "classic";
  return (
    <svg
      data-hero-thumbnail={layout}
      aria-hidden="true"
      viewBox="0 0 240 120"
      style={{ width: "100%", height: 120, background: "var(--a-hover)", borderRadius: 8 }}
    >
      <rect
        x={overlay ? 6 : centered ? 40 : classic ? 100 : editorial ? 122 : 126}
        y={centered ? 65 : 8}
        width={overlay ? 228 : centered ? 160 : classic ? 134 : 106}
        height={centered ? 48 : 104}
        rx={layout === "showcase" ? 16 : 3}
        fill="currentColor"
        opacity=".18"
      />
      {layout === "custom" &&
        [0, 1, 2].flatMap((r) =>
          [0, 1, 2].map((c) => (
            <rect
              key={`${r}-${c}`}
              x={12 + c * 75}
              y={12 + r * 33}
              width={66}
              height={27}
              fill="none"
              stroke="currentColor"
              opacity=".35"
            />
          )),
        )}
      {classic && <circle cx="25" cy="17" r="6" fill="currentColor" />}
      {classic &&
        [150, 163, 176].map((x) => <circle key={x} cx={x} cy="104" r="3" fill="currentColor" />)}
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
