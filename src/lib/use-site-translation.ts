import { useContext, useMemo } from "react";
import { I18nContext, useTranslation } from "react-i18next";
import type { Translate } from "./messages";

export function useSiteTranslation(): Translate {
  const context = useContext(I18nContext);
  if (!context?.i18n) throw new Error("Site translations require an I18nextProvider");
  const { t } = useTranslation("translation", { i18n: context.i18n });
  return useMemo(() => (key, values) => t(key, values ?? {}), [t]);
}
