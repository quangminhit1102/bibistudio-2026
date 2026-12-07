import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  HeroSettings,
  HeroLayout,
  PageBlockDto,
  PublicHeroSlide,
} from "../../../../../backend/src/homepage/contracts";
import { heroSettingsSchema } from "@/components/hero/hero-content";
import { site } from "@/platform/site";
import { AdminHttpError } from "@/lib/admin-http";
import { can } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";
import { Badge, Button, Card, PageTitle } from "../../shared/ui/primitives";
import "./hero-admin.css";
import {
  createHomepageClient,
  HOME_HERO_BLOCK_ID,
  resolveHeroImage,
  loadHeroMedia,
} from "./service";
import { HeroLayoutThumbnail } from "./layout-thumbnails";
import { HeroPreviewFrame } from "./preview-frame";
import type { HeroDraft } from "./block-editors";
const heroLayoutOptions = [
  {
    id: "classic",
    label: "Classic",
    description:
      "Giao diện trang chủ nguyên bản: nội dung cố định từ trang chiếu đầu tiên, ảnh luân phiên.",
  },
  { id: "split", label: "Chia đôi", description: "Ảnh và nội dung nằm cạnh nhau." },
  {
    id: "fullwidth",
    label: "Toàn chiều rộng",
    description: "Ảnh phủ nền, nội dung nằm phía trên.",
  },
  { id: "center", label: "Căn giữa", description: "Nội dung ở giữa, ảnh theo sau." },
  { id: "showcase", label: "Trưng bày", description: "Khung ảnh nổi bật bên nội dung." },
  { id: "editorial", label: "Biên tập", description: "Tiêu đề lớn, chữ và ảnh theo nhịp tạp chí." },
] as const;
export function HeroSettingsForm({
  block,
  slides,
  writable,
  onSave,
}: {
  block: PageBlockDto;
  slides: PublicHeroSlide[];
  writable: boolean;
  onSave: (
    input: { enabled: boolean; settings: HeroSettings; position: number },
    revision: number,
  ) => Promise<PageBlockDto>;
}) {
  const [stored, setStored] = useState(block),
    [settings, setSettings] = useState(block.settings),
    [enabled, setEnabled] = useState(block.enabled),
    [busy, setBusy] = useState(false),
    [blocked, setBlocked] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [preview, setPreview] = useState<HeroLayout>(),
    [viewport, setViewport] = useState<1920 | 768 | 390>(1920),
    [locale, setLocale] = useState<"vi" | "en">("vi");
  const locked = !writable || busy || blocked;
  const save = async (layout = settings.layout) => {
    if (locked) return;
    const parsed = heroSettingsSchema.safeParse({
      ...settings,
      layout,
      ...(layout === "classic" && settings.layout !== "classic" ? { delayMs: 5500 } : {}),
    });
    if (!parsed.success) {
      setError("Khoảng chuyển phải từ 2000 đến 15000 ms và các lựa chọn phải hợp lệ.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const saved = await onSave(
        { enabled, settings: parsed.data, position: stored.position },
        stored.revision,
      );
      setStored(saved);
      setSettings(saved.settings);
      setNotice("Đã lưu bố cục và giao diện.");
    } catch (e) {
      setError(
        e instanceof AdminHttpError && e.status === 409
          ? "Bố cục đã thay đổi. Giữ nguyên bản nháp; tải lại trước khi lưu tiếp."
          : e instanceof Error
            ? e.message
            : "Không thể lưu bố cục.",
      );
      if (e instanceof AdminHttpError && [403, 409].includes(e.status)) setBlocked(true);
    } finally {
      setBusy(false);
    }
  };
  const { createdBy: _created, updatedBy: _updated, ...publicBlock } = stored;
  const draft: HeroDraft = {
    locale,
    block: {
      ...publicBlock,
      blockType: "hero_slider",
      enabled: true,
      settings: {
        ...settings,
        layout: preview ?? settings.layout,
        ...(preview === "classic" && settings.layout !== "classic" ? { delayMs: 5500 } : {}),
      },
      slides,
    },
  };
  return (
    <div className="a-compose-stack">
      <PageTitle
        title="Bố cục Hero"
        description="Chọn bố cục và giao diện; xem trước không lưu dữ liệu."
      />
      {error && (
        <p role="alert" className="a-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {blocked && <Button onClick={() => location.reload()}>Tải lại bố cục</Button>}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))",
          gap: 16,
        }}
      >
        {heroLayoutOptions.map((option) => (
          <section
            aria-label={option.label}
            className="a-card a-hero-layout-card"
            data-active={stored.settings.layout === option.id}
            key={option.id}
          >
            <HeroLayoutThumbnail layout={option.id} />
            <div className="a-hero-layout-heading">
              <h2>{option.label}</h2>
              {stored.settings.layout === option.id && <Badge>Đang dùng</Badge>}
            </div>
            <p>{option.description}</p>
            <div className="a-hero-layout-actions">
              <Button onClick={() => setPreview(option.id)}>Xem trước</Button>
              <Button disabled={locked} onClick={() => void save(option.id)}>
                Áp dụng
              </Button>
            </div>
          </section>
        ))}
      </div>
      <Card>
        <h2>Giao diện</h2>
        <p className="a-compose-hint">
          Các thay đổi chỉ có hiệu lực sau khi lưu. Xem trước dùng bản nháp hiện tại.
        </p>
        {settings.layout === "classic" && (
          <p className="a-compose-hint">
            Classic dùng kiểu dáng nguyên bản; không tùy chỉnh căn chỉnh và hiệu ứng.
          </p>
        )}
        <fieldset disabled={locked} className="a-hero-grid" style={{ border: 0, padding: 0 }}>
          {(["arrows", "dots", "autoplay"] as const).map((key, index) => (
            <label key={key} className="a-hero-switch-row">
              <span>
                <strong>{["Hiện mũi tên", "Hiện dấu chấm", "Tự chuyển trang chiếu"][index]}</strong>
                <small>
                  {
                    [
                      "Điều khiển chuyển ảnh trước / sau.",
                      "Hiển thị vị trí trang chiếu hiện tại.",
                      "Tạm dừng khi tương tác hoặc giảm chuyển động.",
                    ][index]
                  }
                </small>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="a-hero-switch"
                aria-label={["Hiện mũi tên", "Hiện dấu chấm", "Tự chuyển trang chiếu"][index]}
                checked={settings[key]}
                onChange={(event) => setSettings({ ...settings, [key]: event.target.checked })}
              />
            </label>
          ))}
          <label className="a-hero-switch-row">
            <span>
              <strong>Bật Hero Slider</strong>
              <small>Tắt để sử dụng phần giới thiệu mặc định.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="a-hero-switch"
              aria-label="Bật Hero Slider"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
          </label>
          <label className="a-field">
            Khoảng chuyển (ms)
            <input
              type="number"
              min={2000}
              max={15000}
              value={settings.delayMs}
              onChange={(event) =>
                setSettings({ ...settings, delayMs: Number(event.target.value) })
              }
            />
          </label>
          <label className="a-field">
            Hiệu ứng
            <select
              disabled={settings.layout === "classic"}
              value={settings.effect}
              onChange={(event) =>
                setSettings({ ...settings, effect: event.target.value as HeroSettings["effect"] })
              }
            >
              {(["fade", "slide", "zoom", "parallax"] as const).map((effect, index) => (
                <option key={effect} value={effect}>
                  {["Mờ dần", "Trượt", "Thu phóng", "Chiều sâu"][index]}
                </option>
              ))}
            </select>
          </label>
          <label className="a-field">
            Căn ngang
            <select
              disabled={settings.layout === "classic"}
              value={settings.alignH}
              onChange={(event) =>
                setSettings({ ...settings, alignH: event.target.value as HeroSettings["alignH"] })
              }
            >
              {(["left", "center", "right"] as const).map((value, index) => (
                <option key={value} value={value}>
                  {["Trái", "Giữa", "Phải"][index]}
                </option>
              ))}
            </select>
          </label>
          <label className="a-field">
            Căn dọc
            <select
              disabled={settings.layout === "classic"}
              value={settings.alignV}
              onChange={(event) =>
                setSettings({ ...settings, alignV: event.target.value as HeroSettings["alignV"] })
              }
            >
              {(["top", "center", "bottom"] as const).map((value, index) => (
                <option key={value} value={value}>
                  {["Trên", "Giữa", "Dưới"][index]}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={locked}
            loading={busy}
            style={{ justifySelf: "start" }}
          >
            Lưu giao diện
          </Button>
        </fieldset>
      </Card>
      {preview && (
        <Card>
          <h2>Xem trước bản nháp</h2>
          <p>
            Hiển thị tối đa 50 trang chiếu đầu, bao gồm nội dung chưa bật, lưu trữ hoặc lên lịch.
            Không thay đổi dữ liệu công khai.
          </p>
          <div className="a-actions">
            {([1920, 768, 390] as const).map((width, index) => (
              <Button
                key={width}
                aria-pressed={viewport === width}
                onClick={() => setViewport(width)}
              >
                {["Máy tính 1920", "Máy tính bảng 768", "Điện thoại 390"][index]}
              </Button>
            ))}
            <label>
              Ngôn ngữ xem trước{" "}
              <select
                value={locale}
                onChange={(event) => setLocale(event.target.value as "vi" | "en")}
              >
                <option value="vi">Tiếng Việt</option>
                {site.locales.includes("en") && <option value="en">English</option>}
              </select>
            </label>
            <Button onClick={() => setPreview(undefined)}>Đóng xem trước</Button>
          </div>
          <HeroPreviewFrame draft={draft} viewport={viewport} />
        </Card>
      )}
    </div>
  );
}
export function HeroLayoutSettings() {
  const { http, session } = useAdmin(),
    client = useMemo(() => (http ? createHomepageClient(http) : null), [http]),
    [data, setData] = useState<{ block: PageBlockDto; slides: PublicHeroSlide[] }>(),
    [error, setError] = useState(""),
    [warning, setWarning] = useState("");
  const readable = can(session, "homepage", "view");
  useEffect(() => {
    let live = true;
    if (client && http && readable)
      void Promise.all([
        client.getBlock(HOME_HERO_BLOCK_ID),
        client.listSlides({
          blockId: HOME_HERO_BLOCK_ID,
          status: "all",
          pageSize: 50,
          page: 1,
          sort: { field: "position", direction: "asc" },
        }),
      ])
        .then(async ([block, result]) => {
          if (live) setData({ block, slides: [] });
          const media = await loadHeroMedia(
            http,
            result.items.flatMap((row) =>
              [row.imageDesktop, row.imageTablet, row.imageMobile].filter((ref): ref is string =>
                Boolean(ref),
              ),
            ),
          ).catch(() => new Map());
          const resolved = await Promise.allSettled(
            result.items.map(async (row) => {
              const { createdBy: _created, updatedBy: _updated, ...fields } = row;
              const [desktop, tablet, mobile] = await Promise.all([
                resolveHeroImage(row.imageDesktop, http, media),
                row.imageTablet ? resolveHeroImage(row.imageTablet, http, media) : null,
                row.imageMobile ? resolveHeroImage(row.imageMobile, http, media) : null,
              ]);
              return { ...fields, desktop, tablet, mobile };
            }),
          );
          if (live) {
            const slides = resolved.flatMap((value) =>
                value.status === "fulfilled" ? [value.value] : [],
              ),
              failed = resolved.length - slides.length;
            setData({ block, slides });
            setWarning(
              failed
                ? `${failed} trang chiếu có ảnh không đọc được đã được bỏ qua trong xem trước. Bố cục vẫn lưu được bình thường.`
                : "",
            );
          }
        })
        .catch((e) => {
          if (live) setError(e instanceof Error ? e.message : "Không thể tải bố cục.");
        });
    return () => {
      live = false;
    };
  }, [client, http, readable]);
  const save = useCallback(
    (input: { enabled: boolean; settings: HeroSettings; position: number }, revision: number) =>
      client!.updateBlock(HOME_HERO_BLOCK_ID, input, revision),
    [client],
  );
  if (!client || !readable) return <p role="alert">Bạn không có quyền xem bố cục Hero.</p>;
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p>Đang tải bố cục…</p>;
  return (
    <>
      {warning && (
        <p role="status" className="a-compose-hint">
          {warning}
        </p>
      )}
      <HeroSettingsForm
        key={session?.userId}
        {...data}
        writable={can(session, "homepage", "update")}
        onSave={save}
      />
    </>
  );
}
export default HeroLayoutSettings;
