import i18next from "i18next";

export function checkTranslationKeys() {
  i18next.t("nav.home");
  // @ts-expect-error Unknown public message keys must not compile.
  i18next.t("nav.typo");
  // @ts-expect-error A default value must not permit unknown keys.
  i18next.t("nav.typo", "Fallback");
}
