import { useContext, useMemo } from "react";
import { I18nContext, useTranslation } from "react-i18next";
import type { Translate } from "./messages";

export function useSiteI18n() {
  const context = useContext(I18nContext);
  if (!context?.i18n) throw new Error("Site translations require an I18nextProvider");
  return context.i18n;
}

export function useSiteTranslation(): Translate {
  const i18n = useSiteI18n();
  const { t } = useTranslation("translation", { i18n });
  return useMemo(() => (key, values) => t(key, values ?? {}), [t]);
}
