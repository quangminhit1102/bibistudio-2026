import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FloatingDiscovery } from "../../src/components/floating-discovery";

const config = vi.hoisted(() => ({
  discovery: { href: "https://example.com/discover", icon: "/map.svg" } as
    { href: string; icon: string } | undefined,
}));
vi.mock("@/platform/site", () => ({ site: config }));
vi.mock("@/lib/use-site-translation", () => ({
  useSiteTranslation: () => (key: string) =>
    key === "discovery.open" ? "Discover, opens in a new tab" : "Discover",
}));
afterEach(() => {
  config.discovery = { href: "https://example.com/discover", icon: "/map.svg" };
});

it("opens the configured destination safely with translated accessible text", () => {
  render(<FloatingDiscovery />);
  const link = screen.getByRole("link", { name: "Discover, opens in a new tab" });
  expect(link).toHaveAttribute("href", "https://example.com/discover");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveTextContent("Discover");
});

it("renders nothing for a site that has not enabled discovery", () => {
  config.discovery = undefined;
  const view = render(<FloatingDiscovery />);
  expect(view.container).toBeEmptyDOMElement();
});

it("dismisses the discovery link until the page is loaded again", () => {
  const view = render(<FloatingDiscovery />);
  fireEvent.click(screen.getByRole("button"));
  expect(screen.queryByRole("link")).toBeNull();
  view.unmount();
  render(<FloatingDiscovery />);
  expect(screen.getByRole("link")).toBeVisible();
});
