import { useCallback } from "react";
import { tx, type Localized } from "@/data/catalogue";
import { useSiteI18n } from "./use-site-translation";

export function useProductText() {
  const { language } = useSiteI18n();
  return useCallback((value: Localized) => tx(value, language), [language]);
}
