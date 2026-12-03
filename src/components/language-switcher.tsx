// src/components/language-switcher.tsx
import { useState, useRef, useEffect } from "react";
import { ChevronDown, Check } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { useSiteI18n, useSiteTranslation } from "@/lib/use-site-translation";
import { switcherHref } from "@/lib/locale-path";
import { storeLocalePreference } from "@/lib/locale-preference";
import { availableLocales, site } from "@/platform/site";

export type Language = "vi" | "en";

interface LanguageSwitcherProps {
  variant?: "header" | "drawer";
  onDone?: () => void;
}

function VietnamFlag({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
      <rect width="60" height="40" fill="#DA251D" />
      <polygon
        points="30,8 33.2,18.4 44,18.4 35.4,25.2 38.6,35.6 30,28.8 21.4,35.6 24.6,25.2 16,18.4 26.8,18.4"
        fill="#FFCD00"
      />
    </svg>
  );
}

function UkFlag({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
      <rect width="60" height="40" fill="#012169" />
      <path d="M0 0 L60 40 M60 0 L0 40" stroke="white" strokeWidth="8" fill="none" />
      <path d="M0 0 L60 40 M60 0 L0 40" stroke="#C8102E" strokeWidth="5" fill="none" />
      <path d="M30 0 V40 M0 20 H60" stroke="white" strokeWidth="13" fill="none" />
      <path d="M30 0 V40 M0 20 H60" stroke="#C8102E" strokeWidth="8" fill="none" />
    </svg>
  );
}

export function LanguageSwitcher({ variant = "header", onDone }: LanguageSwitcherProps) {
  const t = useSiteTranslation();
  const i18n = useSiteI18n();
  const router = useRouter({ warn: false });
  const languages = [
    {
      code: "vi" as Language,
      label: t("language.vietnamese"),
      short: t("language.viShort"),
      Flag: VietnamFlag,
    },
    {
      code: "en" as Language,
      label: t("language.english"),
      short: t("language.enShort"),
      Flag: UkFlag,
    },
  ].filter((language) => availableLocales.includes(language.code));
  const [open, setOpen] = useState(false);
  const lang = i18n.language;
  const containerRef = useRef<HTMLDivElement>(null);
  const activate = (locale: string) => {
    storeLocalePreference(locale, site);
    setOpen(false);
    onDone?.();
    if (router) {
      const href = switcherHref(router.history.location.href, locale, router.options.basepath);
      const current = router.parseLocation(router.history.location);
      void router.commitLocation({
        ...router.buildLocation({
          to: switcherHref(current.pathname, locale),
          search: () => current.search,
          hash: current.hash,
          _includeValidateSearch: true,
        }),
        publicHref: href,
      });
    }
  };

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("click", onClick);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        containerRef.current?.querySelector("button")?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = languages.find((l) => l.code === lang) ?? languages[0];
  if (!active) return null;
  const ActiveFlag = active.Flag;

  // Drawer: simple vertical list without a popup
  if (variant === "drawer") {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between text-muted-foreground px-2">
          <span className="text-xs font-bold uppercase tracking-[0.2em]">
            {t("language.heading")}
          </span>
          <div className="ml-4 h-px flex-1 bg-border" />
        </div>

        <div className="flex flex-col gap-1 px-2">
          {languages.map((l) => {
            const isActive = l.code === lang;
            const Flag = l.Flag;
            return (
              <Choice
                key={l.code}
                active={isActive}
                activate={() => activate(l.code)}
                className={`flex items-center justify-between rounded-md px-3 py-2.5 ${
                  isActive
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground w-full text-left"
                }`}
              >
                <div className="flex items-center gap-3">
                  <Flag className="size-5 shrink-0 rounded-sm shadow-sm" />
                  {isActive && <Check className="size-4" />}
                  <span className="text-sm font-medium">{l.label}</span>
                </div>
              </Choice>
            );
          })}
        </div>
      </div>
    );
  }

  // Header: compact dropdown
  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm font-medium text-foreground transition hover:border-accent hover:text-accent"
      >
        <ActiveFlag className="size-5 shrink-0 rounded-sm shadow-sm" />
        <span>{active.short}</span>
        <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-48 rounded-lg border border-border bg-background p-1 shadow-lg">
          {languages.map((l) => {
            const isActive = l.code === lang;
            const Flag = l.Flag;
            return (
              <Choice
                key={l.code}
                active={isActive}
                activate={() => activate(l.code)}
                role="option"
                aria-selected={isActive}
                className={`flex items-center justify-between rounded-md px-3 py-2 text-sm ${
                  isActive
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted-foreground w-full text-left"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Flag className="size-5 shrink-0 rounded-sm shadow-sm" />
                  {isActive && <Check className="size-3.5" />}
                  <span>{l.label}</span>
                </div>
              </Choice>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Choice({
  active,
  activate,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { active: boolean; activate: () => void }) {
  return active ? (
    <div {...props} />
  ) : (
    <button
      type="button"
      {...(props as React.ButtonHTMLAttributes<HTMLButtonElement>)}
      onClick={activate}
    />
  );
}
