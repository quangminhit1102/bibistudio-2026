import { useEffect, useRef, useState } from "react";
import type { HeroDraft } from "./block-editors";
import { acceptReady, heroDraftSchema, previewMessage } from "./preview-protocol";
export function HeroPreviewFrame({
  draft,
  viewport,
}: {
  draft: HeroDraft;
  viewport: 1920 | 768 | 390;
}) {
  const frame = useRef<HTMLIFrameElement>(null),
    container = useRef<HTMLDivElement>(null),
    sequence = useRef(0),
    [nonce] = useState(() => crypto.randomUUID()),
    [ready, setReady] = useState(0),
    [available, setAvailable] = useState(viewport as number);
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const resize = () => {
      if (node.clientWidth) setAvailable(node.clientWidth);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (acceptReady(event, frame.current?.contentWindow, location.origin, nonce))
        setReady((value) => value + 1);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [nonce]);
  const valid = heroDraftSchema.safeParse(draft).success && JSON.stringify(draft).length <= 2097152;
  useEffect(() => {
    if (ready && valid)
      frame.current?.contentWindow?.postMessage(
        previewMessage(draft, nonce, ++sequence.current),
        location.origin,
      );
  }, [ready, draft, nonce, valid]);
  const scale = Math.min(1, available / viewport);
  return (
    <div ref={container} style={{ width: "100%", overflow: "auto" }}>
      {!valid ? (
        <p role="alert">Bản nháp quá lớn hoặc không hợp lệ để xem trước.</p>
      ) : (
        <div
          style={{
            height: 900 * scale,
            width: viewport * scale,
            marginInline: "auto",
            overflow: "hidden",
            boxShadow: "0 0 0 1px var(--a-border)",
          }}
        >
          <iframe
            ref={frame}
            title="Xem trước Hero Slider"
            src={"/admin/homepage/preview#" + nonce}
            width={viewport}
            height={900}
            style={{
              width: viewport,
              height: 900,
              border: 0,
              display: "block",
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
            onLoad={() => {
              setReady(0);
              if (valid)
                frame.current?.contentWindow?.postMessage(
                  previewMessage(draft, nonce, ++sequence.current),
                  location.origin,
                );
              frame.current?.contentWindow?.postMessage(
                { type: "HERO_PREVIEW_PING", version: 1, nonce },
                location.origin,
              );
            }}
          />
        </div>
      )}
    </div>
  );
}
