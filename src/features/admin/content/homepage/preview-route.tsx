import { useEffect, useRef, useState } from "react";
import { I18nextProvider } from "react-i18next";
import type { i18n } from "i18next";
import { createLocaleCache } from "@/lib/i18n";
import { renderBlock } from "@/platform/blocks/registry";
import { can } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";
import { acceptPreview, acceptPing } from "./preview-protocol";
import type { HeroDraft } from "./block-editors";
export function HeroPreviewRoute() {
  const { session, sessionLoading } = useAdmin(),
    allowed = session?.kind === "http" && can(session, "homepage", "view"),
    [draft, setDraft] = useState<HeroDraft>(),
    [translation, setTranslation] = useState<{ locale: string; instance: i18n }>(),
    cache = useRef(createLocaleCache()),
    content = useRef<HTMLElement>(null),
    currentSequence = useRef(0);
  useEffect(() => {
    if (!allowed || window.parent === window) return;
    const nonce = location.hash.slice(1);
    if (!/^[a-f0-9-]{36}$/i.test(nonce)) return;
    let sequence = 0;
    const listen = (event: MessageEvent) => {
      if (acceptPing(event, window.parent, location.origin, nonce))
        window.parent.postMessage(
          { type: "HERO_PREVIEW_READY", version: 1, nonce },
          location.origin,
        );
      const value = acceptPreview(event, window.parent, location.origin, nonce, sequence);
      if (value) {
        sequence = value.sequence;
        currentSequence.current = value.sequence;
        setDraft(value.payload);
      }
    };
    window.addEventListener("message", listen);
    window.parent.postMessage({ type: "HERO_PREVIEW_READY", version: 1, nonce }, location.origin);
    return () => window.removeEventListener("message", listen);
  }, [allowed]);
  useEffect(() => {
    let live = true;
    if (draft)
      void cache.current.get(draft.locale).then((instance) => {
        if (live) setTranslation({ locale: draft.locale, instance });
      });
    return () => {
      live = false;
    };
  }, [draft]);
  useEffect(() => {
    const element = content.current;
    if (!element || !allowed || !draft || translation?.locale !== draft.locale) return;
    const report = () => {
      const height = Math.ceil(element.getBoundingClientRect().height);
      if (height > 0 && height <= 8192)
        window.parent.postMessage(
          {
            type: "HERO_PREVIEW_SIZE",
            version: 1,
            nonce: location.hash.slice(1),
            sequence: currentSequence.current,
            height,
          },
          location.origin,
        );
    };
    const observer = new ResizeObserver(report);
    observer.observe(element);
    report();
    return () => observer.disconnect();
  }, [allowed, draft, translation]);
  if (sessionLoading) return <p>Đang xác thực…</p>;
  if (!allowed) return <p role="alert">Bạn không có quyền xem trước Hero Slider.</p>;
  if (!draft || translation?.locale !== draft.locale)
    return <p>Đang chờ bản nháp từ trình quản trị…</p>;
  return (
    <I18nextProvider i18n={translation.instance}>
      <main
        ref={content}
        lang={draft.locale}
        onClickCapture={(event) => {
          if ((event.target as Element).closest("a")) event.preventDefault();
        }}
      >
        {renderBlock(
          {
            ...draft.block,
            enabled: true,
            slides: draft.block.slides.map((slide) => ({
              ...slide,
              active: true,
              archivedAt: null,
            })),
          },
          { locale: draft.locale },
        ) ?? <p>Chưa có trang chiếu để xem trước.</p>}
      </main>
    </I18nextProvider>
  );
}
export default HeroPreviewRoute;
