import { Link, type LinkOptions } from "@tanstack/react-router";
import type { ComponentProps, ReactElement } from "react";
import { useSiteI18n } from "@/lib/use-site-translation";
import {
  publicLinkOptions,
  type PublicDestination,
  type LocalizedDestination,
} from "@/lib/locale-path";
import type { getRouter } from "@/router";

export function LocalizedLink(
  props: PublicDestination &
    Omit<
      ComponentProps<typeof Link<ReturnType<typeof getRouter>, string, LocalizedDestination["to"]>>,
      "to" | "params" | "from"
    >,
): ReactElement {
  const i18n = useSiteI18n();
  const options = publicLinkOptions(props, i18n.language) satisfies LinkOptions<
    ReturnType<typeof getRouter>,
    string,
    LocalizedDestination["to"]
  >;
  return (
    <Link<ReturnType<typeof getRouter>, string, LocalizedDestination["to"]>
      {...props}
      {...options}
    />
  );
}
