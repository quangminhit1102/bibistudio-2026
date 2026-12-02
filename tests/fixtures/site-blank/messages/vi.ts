import resources from "../locales/vi.json" with { type: "json" };
import site from "../site.config.ts";
import { defineMessages, materializeSiteMessages } from "../../../../src/platform/site-contract.ts";

export default defineMessages(materializeSiteMessages(resources, site));
