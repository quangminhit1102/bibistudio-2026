// Texts of the public interface, read from the active site.
import type { MessageKey } from "@/platform/site-contract";

export type Values = Record<string, string | number>;
export type Translate = (key: MessageKey, values?: Values) => string;

let committedTranslator: Translate | undefined;

export function bindCompatibilityTranslator(translate: Translate): void {
  committedTranslator = translate;
}

/** Replaces each `{name}` that has a value; a placeholder without one is kept. */
export function fill(text: string, values: Values = {}): string {
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  );
}

export const t: Translate = (key, values) => {
  if (!committedTranslator) throw new Error("Site translations are not initialized");
  return committedTranslator(key, values);
};
