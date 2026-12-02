import "i18next";
import type { DefaultLocaleResources } from "../platform/site";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: DefaultLocaleResources };
    returnNull: false;
    strictKeyChecks: true;
    keySeparator: false;
    nsSeparator: false;
  }
}
