import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import type { AnyRouteMatch, ErrorComponentProps } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import type { i18n } from "i18next";
import { seoContextFor, bootstrapLocale, type LocaleCache } from "@/lib/i18n";
import { LocalizedLink as Link } from "@/components/localized-link";
import { publicLinkOptions } from "@/lib/locale-path";

import appCss from "../styles.css?url";
import { useSiteTranslation, useSiteI18n } from "@/lib/use-site-translation";
import { site, localeResourceError } from "@/platform/site";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { FloatingContact } from "../components/floating-contact";
import { FloatingDiscovery } from "../components/floating-discovery";
import { isAdminPath } from "../lib/admin-boundary";
import { VisitorTracking } from "../components/visitor-tracking";
import { notFoundHead } from "@/lib/seo";
import { SEO_OG_LOCALES } from "../../backend/src/seo/model";
import { resolveFoundationPath } from "../../backend/src/seo/foundation-locale";
import { removeServerSeoTags } from "@/lib/seo-handoff";

function NotFoundComponent() {
  const t = useSiteTranslation();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">{t("notFound.title")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">{t("notFound.text")}</p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {t("goHome")}
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  const t = useSiteTranslation();
  console.error(error);
  const router = useRouter();
  const i18n = useSiteI18n();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">{t("error.title")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("error.text")}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            {t("error.retry")}
          </button>
          <a
            href={router.buildLocation(publicLinkOptions({ to: "/" }, i18n.language)).href}
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            {t("goHome")}
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
  localeCache: LocaleCache;
  initialI18n?: i18n;
}>()({
  beforeLoad: async ({ context, location, matches }) => {
    const seoPath = (location.href ?? location.pathname).split(/[?#]/)[0];
    const locale = bootstrapLocale(seoPath);
    const seoFallbackLocale = matches?.some(
      ({ staticData }) =>
        staticData &&
        "seoKind" in staticData &&
        (staticData.seoKind === "blog" || staticData.seoKind === "article"),
    )
      ? site.defaultLocale
      : undefined;
    const prefix = seoPath.split("/")[1];
    const seoLocale =
      prefix !== site.defaultLocale && site.locales.includes(prefix) ? prefix : locale;
    try {
      await context.localeCache.get(locale);
      if (seoFallbackLocale && locale !== seoFallbackLocale)
        await context.localeCache.get(seoFallbackLocale);
      if (seoLocale !== locale) await context.localeCache.get(seoLocale);
    } catch (error) {
      await context.localeCache.get(site.defaultLocale).catch(() => {});
      throw error;
    }
    return { locale, seoPath, seoFallbackLocale, ...(seoLocale !== locale ? { seoLocale } : {}) };
  },
  head: ({ matches, match: { context } }) => {
    const hasLoadedChild = matches
      .slice(1)
      .some(
        (match: AnyRouteMatch) =>
          match.routeId !== "/{-$locale}" &&
          match.status !== "notFound" &&
          (match.routeId !== "/{-$locale}/" || match.status === "success"),
      );
    const invalidLocale = matches.some(
      (match: AnyRouteMatch) =>
        match.params?.locale !== undefined &&
        (match.params.locale === site.defaultLocale ||
          !site.locales.includes(match.params.locale) ||
          (context.seoPath && context.seoPath.split("/")[1] !== match.params.locale)),
    );
    const prefix = context.seoPath?.split("/")[1];
    const invalidAlternate =
      prefix &&
      prefix !== site.defaultLocale &&
      site.locales.includes(prefix) &&
      !resolveFoundationPath(context.seoPath, {
        defaultLocale: site.defaultLocale,
        locales: site.locales,
      });
    const missing =
      invalidLocale || invalidAlternate || (matches[0]?._notFound && !hasLoadedChild)
        ? notFoundHead(
            seoContextFor(context),
            context.seoPath ?? (typeof window === "undefined" ? "/" : window.location.pathname),
          )
        : undefined;
    return {
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        { title: site.name },
        { name: "author", content: site.name },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
        ...(missing?.meta ?? []),
      ],
      links: [
        {
          rel: "stylesheet",
          href: appCss,
        },
        ...(site.preconnect ?? []).map(({ href, crossOrigin }) => ({
          rel: "preconnect",
          href,
          ...(crossOrigin ? { crossOrigin: "anonymous" as const } : {}),
        })),
        ...site.fonts.map(({ href }) => ({ rel: "stylesheet", href })),
        { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
        ...(missing?.links ?? []),
      ],
      ...(missing ? { scripts: missing.scripts } : {}),
    };
  },

  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: () => (
    <CommittedLocale>
      <NotFoundComponent />
    </CommittedLocale>
  ),
  errorComponent: (props) => (
    <CommittedLocale>
      <ErrorComponent {...props} />
    </CommittedLocale>
  ),
});

function ServerSeoHandoff() {
  const ready = useRouterState({
    select: (state) =>
      state.matches.some((match) => match.links?.some((link) => link?.rel === "canonical")),
  });
  useLayoutEffect(() => {
    if (ready) removeServerSeoTags(document);
  }, [ready]);
  return null;
}

function RootShell({ children }: { children: ReactNode }) {
  const language = useRouterState({ select: (state) => documentLanguage(state.matches) });
  if (import.meta.env.VITE_BIBI_CSR === "true") {
    return (
      <>
        <HeadContent />
        <ServerSeoHandoff />
        {children}
      </>
    );
  }
  return (
    <html lang={language}>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

// Images fade in from the paper background once loaded (skips cached/already-complete ones).
function ImageFade() {
  useEffect(() => {
    const mark = (img: HTMLImageElement) => {
      if (img.dataset.fade) return;
      img.dataset.fade = "1";
      if (img.closest("[data-hero-image]") || (img.complete && img.naturalWidth)) return;
      img.classList.add("img-loading");
      const done = () => img.classList.remove("img-loading");
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", done, { once: true });
    };
    document.querySelectorAll("img").forEach(mark);
    const mo = new MutationObserver((ms) =>
      ms.forEach((m) =>
        m.addedNodes.forEach((n) => {
          if (n instanceof HTMLImageElement) mark(n);
          else if (n instanceof HTMLElement) n.querySelectorAll("img").forEach(mark);
        }),
      ),
    );
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  return null;
}

function documentLanguage(matches: AnyRouteMatch[]): string {
  const context = matches.at(-1)?.context;
  const prefix = context?.seoPath?.split("/")[1];
  if (prefix && site.locales.includes(prefix)) return prefix;
  if (context?.locale) return context.locale;
  for (const match of [...matches].reverse()) {
    const signal = match.meta?.find(
      (meta) => meta && "property" in meta && meta.property === "og:locale",
    );
    if (signal && "content" in signal) {
      const language = site.locales.find(
        (locale) => (SEO_OG_LOCALES[locale] ?? locale.replaceAll("-", "_")) === signal.content,
      );
      if (language) return language;
    }
  }
  return matches.at(-1)?.context.locale ?? site.defaultLocale;
}

function CommittedLocale({ children }: { children: ReactNode }) {
  const router = useRouter();
  const language = useRouterState({ select: (state) => documentLanguage(state.matches) });
  const i18n = useRouterState({
    select: (state): i18n | undefined => {
      const { localeCache, initialI18n } = router.options.context;
      try {
        for (let index = state.matches.length - 1; index >= 0; index--) {
          const locale = state.matches[index].context.locale;
          if (locale) return localeCache.read(locale);
        }
        return (
          initialI18n ??
          localeCache.read(bootstrapLocale(state.location.pathname, router.options.basepath))
        );
      } catch {
        try {
          return initialI18n ?? localeCache.read(site.defaultLocale);
        } catch {
          return undefined;
        }
      }
    },
  });
  useEffect(() => {
    if (i18n) document.documentElement.lang = language;
  }, [i18n, language]);
  if (!i18n)
    return (
      <div role="alert">
        <h1>{localeResourceError}</h1>
      </div>
    );
  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const pathname = useRouterState({
    select: (state) =>
      state.matches.every((match) => match.status === "success") ? state.location.pathname : "",
  });
  const admin = useRouterState({
    select: (state) =>
      isAdminPath(state.location.pathname, import.meta.env.VITE_ROUTER_BASEPATH || "/"),
  });

  return (
    <CommittedLocale>
      <QueryClientProvider client={queryClient}>
        {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
        <Outlet />
        {!admin && <VisitorTracking pathname={pathname} />}
        {!admin && <FloatingContact />}
        {!admin && <FloatingDiscovery />}
        {!admin && <ImageFade />}
      </QueryClientProvider>
    </CommittedLocale>
  );
}
