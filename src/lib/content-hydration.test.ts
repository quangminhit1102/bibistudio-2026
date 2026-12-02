import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { setInitialYear, useCurrentYear } from "./current-year";

function Year() {
  return createElement("time", null, useCurrentYear());
}

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  setInitialYear();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("uses the current year without a prerender snapshot", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2031-06-01T12:00:00Z"));
  expect(renderToString(createElement(Year))).toBe("<time>2031</time>");
});

it("hydrates the server year before adopting a different client year", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2031-06-01T12:00:00Z"));
  setInitialYear(2030);
  const element = document.createElement("div");
  element.innerHTML = renderToString(createElement(Year));
  document.body.append(element);
  expect(element.textContent).toBe("2030");
  const original = element.firstElementChild;
  const onRecoverableError = vi.fn();
  await act(async () => { root = hydrateRoot(element, createElement(Year), { onRecoverableError }); });
  expect(element.firstElementChild).toBe(original);
  expect(element.textContent).toBe("2031");
  expect(onRecoverableError).not.toHaveBeenCalled();
});

it("rejects an invalid snapshot year", () => {
  expect(() => setInitialYear(Number.NaN)).toThrow("Invalid initial year");
});
