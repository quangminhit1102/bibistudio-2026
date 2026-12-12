import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { Tabs } from "radix-ui";
import "./hero-admin.css";
import type {
  HeroSlideDto,
  HeroSlideInput,
  HeroImage,
  PublicHeroSlide,
} from "../../../../../backend/src/homepage/contracts";
import { heroSlideInputSchema } from "../../../../../backend/src/homepage/definitions";
import { AdminHttpError } from "@/lib/admin-http";
import { can } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";
import { useUnsavedChanges } from "../../shared/forms/unsaved-guard";
import { Button, Card, ConfirmDialog, PageTitle } from "../../shared/ui/primitives";
import MediaPicker from "../components/media-picker";
import { blockEditors, emptyHeroInput, toLocalDateTime, type HeroDraft } from "./block-editors";
import { createHomepageClient, resolveHeroImage, HOME_HERO_BLOCK_ID } from "./service";
import { HeroPreviewFrame } from "./preview-frame";
import { HeroDesigner } from "./designer/hero-designer";
function inputOf(row: HeroSlideInput): HeroSlideInput {
  return Object.fromEntries(
    Object.keys(emptyHeroInput()).map((key) => [key, row[key as keyof HeroSlideInput]]),
  ) as unknown as HeroSlideInput;
}
const formOf = (row: HeroSlideInput) => ({
  ...inputOf(row),
  publishAt: toLocalDateTime(row.publishAt),
  expireAt: toLocalDateTime(row.expireAt),
});
const textFields = [
  ["title", "Tiêu đề"],
  ["subtitle", "Phụ đề"],
  ["description", "Mô tả"],
  ["primaryText", "Nhãn nút chính"],
  ["secondaryText", "Nhãn nút phụ"],
  ["alt", "Văn bản thay thế"],
  ["imageTitle", "Tiêu đề ảnh"],
] as const;
type ImageKey = "imageDesktop" | "imageTablet" | "imageMobile";
const images: [ImageKey, string, string][] = [
  ["imageDesktop", "desktop", "1920×900"],
  ["imageTablet", "tablet", "1280×720"],
  ["imageMobile", "mobile", "780×1040"],
];
export function HeroEditorForm({
  initial,
  onSave,
  resolveImage,
  writable,
  publishable = writable,
  designable = false,
  previewLayout = "split",
  preview,
  actorNames = {},
}: {
  initial: HeroSlideInput & Partial<HeroSlideDto>;
  onSave: (input: HeroSlideInput) => Promise<HeroSlideDto>;
  resolveImage: (reference: string) => Promise<HeroImage>;
  writable: boolean;
  publishable?: boolean;
  designable?: boolean;
  previewLayout?: import("../../../../../backend/src/homepage/contracts").HeroLayout;
  preview?: (draft: HeroDraft) => ReactNode;
  actorNames?: Record<string, string>;
}) {
  const methods = useForm({ defaultValues: formOf(initial) }),
    { register, watch, handleSubmit, reset, setValue } = methods,
    values = watch();
  const [baseline, setBaseline] = useState(() => JSON.stringify(formOf(initial))),
    [locale, setLocale] = useState<"vi" | "en">("vi"),
    [editorTab, setEditorTab] = useState("content"),
    [error, setError] = useState(""),
    [blocked, setBlocked] = useState(false),
    [busy, setBusy] = useState(false),
    [media, setMedia] = useState<Record<string, HeroImage>>({}),
    [mediaError, setMediaError] = useState(""),
    [saved, setSaved] = useState(false);
  const saving = useRef(false),
    draftId = useRef(crypto.randomUUID()),
    dirty = JSON.stringify(values) !== baseline,
    guard = useUnsavedChanges(dirty);
  const refs = [values.imageDesktop, values.imageTablet, values.imageMobile].filter(
      (v): v is string => Boolean(v),
    ),
    signature = JSON.stringify(refs);
  useEffect(() => {
    let live = true;
    setMedia({});
    setMediaError("");
    void Promise.all(
      (JSON.parse(signature) as string[]).map(
        async (ref) => [ref, await resolveImage(ref)] as const,
      ),
    )
      .then((entries) => {
        if (live) setMedia(Object.fromEntries(entries));
      })
      .catch((e) => {
        if (live) setMediaError(e instanceof Error ? e.message : "Không đọc được ảnh");
      });
    return () => {
      live = false;
    };
  }, [signature, resolveImage]);
  const pending = refs.some((ref) => !media[ref]),
    desktop = media[values.imageDesktop],
    locked = !writable || blocked || busy,
    saveLocked = blocked || busy || (!writable && !publishable && !designable);
  const utcDate = (value: string, key: "publishAt" | "expireAt") =>
    !value
      ? null
      : value === toLocalDateTime(initial[key])
        ? initial[key]
        : new Date(value).toISOString();
  let draft: HeroDraft | undefined;
  const parsed = heroSlideInputSchema.safeParse({
    ...values,
    publishAt: utcDate(values.publishAt, "publishAt"),
    expireAt: utcDate(values.expireAt, "expireAt"),
  });
  if (parsed.success && desktop && !pending) {
    const slide: PublicHeroSlide = {
      ...parsed.data,
      id: initial.id ?? draftId.current,
      archivedAt: null,
      revision: initial.revision ?? 0,
      createdAt: initial.createdAt ?? new Date().toISOString(),
      updatedAt: initial.updatedAt ?? new Date().toISOString(),
      desktop,
      tablet: values.imageTablet ? media[values.imageTablet] : null,
      mobile: values.imageMobile ? media[values.imageMobile] : null,
    };
    draft = {
      locale,
      block: {
        id: values.blockId,
        pageKey: "/",
        blockType: "hero_slider",
        position: 0,
        enabled: true,
        settings: {
          ...blockEditors.hero_slider.defaults,
          layout: editorTab === "design" ? "custom" : previewLayout,
          autoplay: false,
        },
        revision: 0,
        createdAt: slide.createdAt,
        updatedAt: slide.updatedAt,
        slides: [slide],
      },
    };
  }
  const submit = handleSubmit(async (current) => {
    if (saving.current || saveLocked || pending) return;
    setSaved(false);
    const result = heroSlideInputSchema.safeParse({
      ...current,
      ...(!writable
        ? Object.fromEntries(
            Object.keys(heroSlideInputSchema.shape).map((key) => [
              key,
              initial[key as keyof HeroSlideInput],
            ]),
          )
        : {}),
      design: designable ? current.design : initial.design,
      active: publishable ? current.active : initial.active,
      publishAt: publishable ? utcDate(current.publishAt, "publishAt") : initial.publishAt,
      expireAt: publishable ? utcDate(current.expireAt, "expireAt") : initial.expireAt,
    });
    if (!result.success || !desktop) {
      setError("Kiểm tra tiêu đề VI, ảnh desktop, CTA, ngày xuất bản và các giá trị hợp lệ.");
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const row = await onSave(result.data);
      const next = formOf(row);
      reset(next);
      setBaseline(JSON.stringify(next));
      setSaved(true);
    } catch (e) {
      const conflict = e instanceof AdminHttpError && e.status === 409;
      setError(
        conflict
          ? "Bản ghi đã thay đổi. Nội dung chưa lưu vẫn được giữ; tải lại bản mới và thử lại."
          : e instanceof Error
            ? e.message
            : "Không thể lưu.",
      );
      if (e instanceof AdminHttpError && [403, 409].includes(e.status)) setBlocked(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  });
  const contentField = (base: (typeof textFields)[number][0], label: string) => {
    const key = (locale === "en" ? base + "En" : base) as typeof base | `${typeof base}En`;
    return (
      <label
        className="a-field"
        key={key}
        style={base === "description" ? { gridColumn: "1 / -1" } : undefined}
      >
        {label} ({locale.toUpperCase()})
        {base === "description" || base === "title" ? (
          <textarea rows={3} {...register(key)} />
        ) : (
          <input {...register(key)} />
        )}
      </label>
    );
  };
  const localDate = (value?: string | null) =>
    value && Number.isFinite(Date.parse(value))
      ? new Intl.DateTimeFormat("vi-VN", {
          dateStyle: "medium",
          timeStyle: "short",
          hour12: false,
        }).format(new Date(value))
      : "—";
  return (
    <>
      <form className="a-compose a-compose-stack" onSubmit={submit} noValidate>
        <PageTitle
          title={initial.id ? "Sửa trang chiếu" : "Thêm trang chiếu"}
          description="Soạn nội dung VI/EN; chỉ xuất bản theo trạng thái và lịch đã lưu."
          actions={
            <>
              <Button onClick={() => history.back()}>Quay lại</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={saveLocked || pending || Boolean(mediaError)}
                loading={busy}
              >
                Lưu trang chiếu
              </Button>
            </>
          }
        />
        {error && (
          <p role="alert" className="a-error">
            {error}
          </p>
        )}
        {saved && <p role="status">Đã lưu trang chiếu.</p>}
        {blocked && <Button onClick={() => location.reload()}>Tải lại bản mới</Button>}
        {designable && (
          <div role="tablist" aria-label="Biên tập trang chiếu" className="a-actions">
            <Button
              role="tab"
              aria-selected={editorTab === "content"}
              onClick={() => setEditorTab("content")}
            >
              Nội dung
            </Button>
            <Button
              role="tab"
              aria-selected={editorTab === "design"}
              onClick={() => setEditorTab("design")}
            >
              Thiết kế
            </Button>
          </div>
        )}
        {designable && editorTab === "design" && (
          <HeroDesigner
            value={values.design}
            onChange={(design) => setValue("design", design, { shouldDirty: true })}
            disabled={saveLocked}
          />
        )}
        <div hidden={editorTab === "design"}>
          <fieldset
            className="a-compose-stack"
            disabled={saveLocked}
            style={{ border: 0, padding: 0, minWidth: 0 }}
          >
            <fieldset
              className="a-compose-stack"
              disabled={locked}
              style={{ border: 0, padding: 0, minWidth: 0 }}
            >
              <Card>
                <Tabs.Root
                  value={locale}
                  onValueChange={(value) => setLocale(value as "vi" | "en")}
                >
                  <Tabs.List className="a-actions" aria-label="Ngôn ngữ nội dung">
                    {(["vi", "en"] as const).map((language) => (
                      <Tabs.Trigger key={language} value={language} asChild>
                        <Button
                          key={language}
                          variant={locale === language ? "secondary" : "ghost"}
                        >
                          {language === "vi" ? "Tiếng Việt" : "English"}
                        </Button>
                      </Tabs.Trigger>
                    ))}
                  </Tabs.List>
                  <p className="a-compose-hint">
                    Tiếng Việt là nội dung gốc. EN để trống sẽ dùng bản VI. Classic: tiêu đề xuống
                    dòng bằng Enter; bọc cả dòng trong *...* để in nghiêng, màu nhấn. Chỉ Classic
                    diễn giải dấu *; bố cục khác hiển thị tiêu đề thường và không hiện dấu *. Nội
                    dung Classic luôn lấy từ trang chiếu hiệu lực đầu tiên.
                  </p>
                  <Tabs.Content value={locale} className="a-compose-stack">
                    <section className="a-compose-stack">
                      <h2>Nội dung</h2>
                      <div className="a-hero-grid">
                        {textFields.slice(0, 3).map(([base, label]) => contentField(base, label))}
                      </div>
                    </section>
                    <section className="a-compose-stack">
                      <h2>Nút CTA</h2>
                      <div className="a-hero-grid">
                        {contentField("primaryText", "Nhãn nút chính")}
                        <label className="a-field">
                          URL nút chính
                          <input {...register("primaryUrl")} />
                        </label>
                        {contentField("secondaryText", "Nhãn nút phụ")}
                        <label className="a-field">
                          URL nút phụ
                          <input {...register("secondaryUrl")} />
                        </label>
                      </div>
                      <p className="a-compose-hint">
                        URL dùng chung cho VI/EN. Dùng đường dẫn nội bộ hoặc HTTPS.
                      </p>
                    </section>
                    <section className="a-compose-stack">
                      <h2>SEO ảnh</h2>
                      <div className="a-hero-grid">
                        {contentField("alt", "Văn bản thay thế")}
                        {contentField("imageTitle", "Tiêu đề ảnh")}
                      </div>
                    </section>
                  </Tabs.Content>
                </Tabs.Root>
              </Card>
              <Card>
                <h2>Ảnh và tiêu điểm</h2>
                <div className="a-hero-grid a-hero-media-grid">
                  {images.map(([key, label, recommendation]) => (
                    <section key={key} aria-label={"Ảnh " + label} className="a-hero-media-card">
                      <h3>
                        Ảnh {label}
                        {key === "imageDesktop" ? " (bắt buộc)" : ""}
                      </h3>
                      <p className="a-compose-hint">
                        Khuyến nghị {recommendation} · không cắt ảnh tự động.
                      </p>
                      <div className="a-hero-thumbnail">
                        {values[key] && media[values[key]!] ? (
                          <>
                            <img
                              src={media[values[key]!].url}
                              alt={"Xem ảnh " + label}
                              style={{ objectPosition: `${values.focalX}% ${values.focalY}%` }}
                            />
                            <span
                              aria-hidden
                              className="a-hero-focal-marker"
                              style={{ left: `${values.focalX}%`, top: `${values.focalY}%` }}
                            />
                          </>
                        ) : (
                          <span>Chưa có ảnh xem trước</span>
                        )}
                      </div>
                      {values[key] && media[values[key]!] && (
                        <>
                          <a
                            href={media[values[key]!].url}
                            download={
                              values[key]!.startsWith("/")
                                ? values[key]!.split("/").pop()
                                : `hero-${label}.${media[values[key]!].mime.split("/")[1].replace("jpeg", "jpg")}`
                            }
                          >
                            {values[key]!.startsWith("/")
                              ? values[key]!.split("/").pop()
                              : `hero-${label}.${media[values[key]!].mime.split("/")[1].replace("jpeg", "jpg")}`}
                          </a>
                          <p className="a-compose-hint">
                            {media[values[key]!].width} × {media[values[key]!].height} ·{" "}
                            {media[values[key]!].mime}
                          </p>
                          {!values[key]!.startsWith("/") && (
                            <p className="a-compose-hint">Tên tải về; CMS không lưu tên tệp gốc.</p>
                          )}
                        </>
                      )}
                      {key === "imageDesktop" &&
                        desktop &&
                        (desktop.width < 1920 || desktop.height < 900) && (
                          <p role="status" className="a-hero-warning">
                            Ảnh desktop nhỏ hơn khuyến nghị 1920×900; vẫn có thể lưu.
                          </p>
                        )}
                      <div className="a-hero-media-actions">
                        {values[key] && (
                          <Button
                            onClick={() =>
                              setValue(key, key === "imageDesktop" ? "" : null, {
                                shouldDirty: true,
                              })
                            }
                          >
                            Bỏ ảnh {label}
                          </Button>
                        )}
                        <MediaPicker
                          serverOnly
                          scope="hero"
                          max={1}
                          showSelection={false}
                          value={values[key] ? [values[key]!] : []}
                          onChange={(ids) =>
                            setValue(key, ids[0] ?? (key === "imageDesktop" ? "" : null), {
                              shouldDirty: true,
                            })
                          }
                        />
                      </div>
                    </section>
                  ))}
                </div>
                {mediaError && <p role="alert">{mediaError}</p>}
                {pending && !mediaError && <p>Đang đọc kích thước ảnh…</p>}
                <p className="a-compose-hint">
                  Điểm xanh là tiêu điểm của ảnh. 0–100% theo chiều ngang / dọc.
                </p>
                <div className="a-hero-grid">
                  {(["X", "Y"] as const).map((axis) => (
                    <label key={axis} className="a-field">
                      Tiêu điểm {axis}
                      <input
                        type="number"
                        min={0}
                        max={100}
                        {...register(`focal${axis}`, { valueAsNumber: true })}
                      />
                    </label>
                  ))}
                </div>
              </Card>
            </fieldset>
            <Card>
              <h2>Xuất bản</h2>
              {!publishable && (
                <p className="a-compose-hint">
                  Cần quyền Xuất bản để đổi trạng thái hoặc lịch xuất bản.
                </p>
              )}
              <label className="a-hero-switch-row">
                <span>Đang hoạt động</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="a-hero-switch"
                  {...register("active")}
                  disabled={!publishable || saveLocked}
                />
              </label>
              <p className="a-compose-hint">Thứ tự trang chiếu được quản lý tại danh sách Hero.</p>
              <label className="a-field">
                Mã theo dõi
                <input {...register("trackingKey")} disabled={locked} />
              </label>
              <div className="a-hero-grid">
                <label className="a-field">
                  Bắt đầu xuất bản
                  <input
                    type="datetime-local"
                    lang="vi"
                    {...register("publishAt")}
                    disabled={!publishable || saveLocked}
                  />
                </label>
                <label className="a-field">
                  Hết hạn
                  <input
                    type="datetime-local"
                    lang="vi"
                    {...register("expireAt")}
                    disabled={!publishable || saveLocked}
                  />
                </label>
              </div>
              <p className="a-compose-hint">
                Nhập giờ 24 giờ theo múi giờ của thiết bị; định dạng ngày tùy trình duyệt. Máy chủ
                lưu UTC.
              </p>
            </Card>
          </fieldset>
        </div>
        {initial.id && (
          <Card>
            <h2>Thông tin máy chủ</h2>
            <dl className="a-hero-metadata">
              <dt>Phiên bản</dt>
              <dd>{initial.revision}</dd>
              <dt>Tạo</dt>
              <dd>{localDate(initial.createdAt)}</dd>
              <dt>Cập nhật</dt>
              <dd>{localDate(initial.updatedAt)}</dd>
              <dt>Người tạo</dt>
              <dd>{initial.createdByLabel || actorNames[initial.createdBy ?? ""] || "—"}</dd>
              <dt>Người cập nhật</dt>
              <dd>{initial.updatedByLabel || actorNames[initial.updatedBy ?? ""] || "—"}</dd>
            </dl>
            {initial.archivedAt && (
              <p>
                Đã lưu trữ: {localDate(initial.archivedAt)}. Khôi phục có thể xuất bản ngay theo
                trạng thái và lịch.
              </p>
            )}
          </Card>
        )}
        {preview && (
          <Card>
            <h2>Xem trước bản nháp</h2>
            <p>
              Bao gồm nội dung chưa lưu, chưa bật hoặc lên lịch; không thay đổi dữ liệu công khai.
            </p>
            {draft ? preview(draft) : <p>Nhập tiêu đề VI và chọn ảnh hợp lệ để xem trước.</p>}
          </Card>
        )}
      </form>
      <ConfirmDialog
        open={guard.status === "blocked"}
        title="Rời trang khi chưa lưu?"
        description="Các thay đổi chưa lưu sẽ bị mất."
        onConfirm={() => guard.proceed?.()}
        onCancel={() => guard.reset?.()}
      />
    </>
  );
}
export function HeroSlideEditor({ id }: { id?: string }) {
  const [previewWidth, setPreviewWidth] = useState<1920 | 768 | 390>();
  const { http, session } = useAdmin(),
    client = useMemo(() => (http ? createHomepageClient(http) : null), [http]),
    [row, setRow] = useState<HeroSlideDto>(),
    [previewLayout, setPreviewLayout] =
      useState<import("../../../../../backend/src/homepage/contracts").HeroLayout>("split"),
    [error, setError] = useState(""),
    [ready, setReady] = useState(!id);
  const readable = can(session, "hero", "view"),
    writable = can(session, "hero", id || row ? "update" : "create");
  useEffect(() => {
    let live = true;
    if (!client || !readable || !id) return;
    setReady(false);
    void client
      .getSlide(id)
      .then((value) => {
        if (live) {
          setRow(value);
          setReady(true);
        }
      })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e.message : "Không đọc được bản ghi.");
      });
    return () => {
      live = false;
    };
  }, [id, client, readable]);
  useEffect(() => {
    let live = true;
    if (client && readable)
      void client
        .getBlock(HOME_HERO_BLOCK_ID)
        .then((block) => {
          if (live) setPreviewLayout(block.settings.layout);
        })
        .catch(() => {
          if (live) setError("Không đọc được bố cục xem trước. Tải lại trang để thử lại.");
        });
    return () => {
      live = false;
    };
  }, [client, readable]);
  const resolve = useCallback(
    (reference: string) => {
      if (!http) return Promise.reject(new Error("Cần kết nối máy chủ."));
      return resolveHeroImage(reference, http);
    },
    [http],
  );
  if (!client || !readable)
    return <p role="alert">Bạn không có quyền xem Hero Slider hoặc chưa kết nối máy chủ.</p>;
  if (error) return <p role="alert">{error}</p>;
  if (!ready) return <p>Đang tải trang chiếu…</p>;
  return (
    <HeroEditorForm
      key={id ?? "new"}
      initial={row ?? emptyHeroInput()}
      actorNames={
        session?.kind === "http" ? { [session.userId]: session.principal.displayName } : undefined
      }
      writable={writable}
      publishable={can(session, "hero", "publish")}
      designable={can(session, "hero", "design")}
      previewLayout={previewLayout}
      resolveImage={resolve}
      preview={(draft) => (
        <>
          <div className="a-actions">
            {([1920, 768, 390] as const).map((width) => (
              <Button key={width} onClick={() => setPreviewWidth(width)}>
                Xem trước {width}
              </Button>
            ))}
            {previewWidth && (
              <Button onClick={() => setPreviewWidth(undefined)}>Đóng xem trước</Button>
            )}
          </div>
          {previewWidth && <HeroPreviewFrame draft={draft} viewport={previewWidth} />}
        </>
      )}
      onSave={async (input) => {
        const saved = row
          ? await client.updateSlide(row.id, input, row.revision)
          : await client.createSlide(input);
        setRow(saved);
        return saved;
      }}
    />
  );
}
export default HeroSlideEditor;
