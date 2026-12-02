import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Translate } from "./messages";

export function useSiteTranslation(): Translate {
  const { t } = useTranslation("translation");
  return useMemo(() => (key, values) => t(key, values ?? {}), [t]);
}
