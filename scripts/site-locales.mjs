import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineMessages, indexableLocalesFor } from "../src/platform/site-contract.ts";

const placeholders = (text) =>
  [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

export function validateLocaleResources(reference, candidate, locale) {
  const fail = (message) => {
    throw new Error(`Locale ${locale}: ${message}`);
  };
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail("expected a flat string dictionary");
  for (const key of Object.keys(reference)) {
    if (!Object.hasOwn(candidate, key)) fail(`missing key ${key}`);
    if (typeof candidate[key] !== "string") fail(`non-string value at ${key}`);
    if (
      candidate[key].trim() &&
      JSON.stringify(placeholders(reference[key])) !== JSON.stringify(placeholders(candidate[key]))
    )
      fail(`placeholder mismatch at ${key}`);
  }
  for (const key of Object.keys(candidate))
    if (!Object.hasOwn(reference, key)) fail(`unexpected key ${key}`);
}

export function resolveLocaleResources(reference, candidate) {
  return Object.fromEntries(
    Object.entries(reference).map(([key, value]) => [
      key,
      candidate[key]?.trim() ? candidate[key] : value,
    ]),
  );
}

export async function readSiteLocaleBundle(siteDir, config) {
  const { defaultLocale, locales } = config;
  if (
    !Array.isArray(locales) ||
    !locales.length ||
    new Set(locales).size !== locales.length ||
    !locales.includes(defaultLocale) ||
    locales.some(
      (locale) =>
        typeof locale !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale),
    )
  )
    throw new Error("Invalid site locale configuration");
  indexableLocalesFor(config);
  const read = async (locale) => {
    try {
      return JSON.parse(await readFile(join(siteDir, "locales", locale + ".json"), "utf8"));
    } catch (error) {
      throw new Error(`Locale ${locale}: ${error.message}`, { cause: error });
    }
  };
  const reference = await read(defaultLocale);
  validateLocaleResources(reference ?? {}, reference, defaultLocale);
  defineMessages(reference);
  for (const [key, value] of Object.entries(reference))
    if (!value.trim()) throw new Error(`Locale ${defaultLocale}: empty default value at ${key}`);
  const raw = {},
    effective = {};
  for (const locale of locales) {
    const candidate = locale === defaultLocale ? reference : await read(locale);
    validateLocaleResources(reference, candidate, locale);
    raw[locale] = candidate;
    effective[locale] = resolveLocaleResources(reference, candidate);
  }
  return { raw, effective };
}

export async function readSiteLocales(siteDir, config) {
  return (await readSiteLocaleBundle(siteDir, config)).effective;
}
