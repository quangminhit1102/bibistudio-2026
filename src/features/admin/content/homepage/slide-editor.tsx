import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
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
import { createHomepageClient, resolveHeroImage } from "./service";
import { HeroPreviewFrame } from "./preview-frame";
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
  preview,
}: {
  initial: HeroSlideInput & Partial<HeroSlideDto>;
  onSave: (input: HeroSlideInput) => Promise<HeroSlideDto>;
  resolveImage: (reference: string) => Promise<HeroImage>;
  writable: boolean;
  preview?: (draft: HeroDraft) => ReactNode;
}) {
  const methods = useForm({ defaultValues: formOf(initial) }),
    { register, watch, handleSubmit, reset, setValue } = methods,
    values = watch();
  const [baseline, setBaseline] = useState(() => JSON.stringify(formOf(initial))),
    [locale, setLocale] = useState<"vi" | "en">("vi"),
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
    locked = !writable || blocked || busy;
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
        settings: { ...blockEditors.hero_slider.defaults, autoplay: false },
        revision: 0,
        createdAt: slide.createdAt,
        updatedAt: slide.updatedAt,
        slides: [slide],
      },
    };
  }
  const submit = handleSubmit(async (current) => {
    if (saving.current || locked || pending) return;
    setSaved(false);
    const result = heroSlideInputSchema.safeParse({
      ...current,
      publishAt: utcDate(current.publishAt, "publishAt"),
      expireAt: utcDate(current.expireAt, "expireAt"),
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
                disabled={locked || pending || Boolean(mediaError)}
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
        <fieldset
          className="a-compose-stack"
          disabled={locked}
          style={{ border: 0, padding: 0, minWidth: 0 }}
        >
          <Card>
            <div className="a-actions" role="tablist" aria-label="Ngôn ngữ nội dung">
              {(["vi", "en"] as const).map((language) => (
                <Button
                  key={language}
                  role="tab"
                  aria-selected={locale === language}
                  onClick={() => setLocale(language)}
                >
                  {language === "vi" ? "Tiếng Việt" : "English"}
                </Button>
              ))}
            </div>
            <p>Tiếng Việt là nội dung gốc. EN để trống sẽ dùng bản VI.</p>
            {textFields.map(([base, label]) => {
              const key = (locale === "en" ? base + "En" : base) as
                typeof base | `${typeof base}En`;
              return (
                <label className="a-field" key={key}>
                  {label} ({locale.toUpperCase()})
                  {base === "description" ? (
                    <textarea {...register(key)} />
                  ) : (
                    <input {...register(key)} />
                  )}
                </label>
              );
            })}
            <label className="a-field">
              URL nút chính
              <input {...register("primaryUrl")} />
            </label>
            <label className="a-field">
              URL nút phụ
              <input {...register("secondaryUrl")} />
            </label>
          </Card>
          <Card>
            <h2>Ảnh và tiêu điểm</h2>
            {images.map(([key, label, recommendation]) => (
              <section key={key} aria-label={"Ảnh " + label}>
                <h3>
                  Ảnh {label}
                  {key === "imageDesktop" ? " (bắt buộc)" : ""}
                </h3>
                <p>Khuyến nghị {recommendation} · không cắt ảnh tự động.</p>
                {values[key] && (
                  <>
                    <code>{values[key]}</code>
                    <Button
                      onClick={() =>
                        setValue(key, key === "imageDesktop" ? "" : null, { shouldDirty: true })
                      }
                    >
                      Bỏ ảnh {label}
                    </Button>
                  </>
                )}
                <MediaPicker
                  scope="homepage"
                  max={1}
                  showSelection={false}
                  value={values[key] ? [values[key]!] : []}
                  onChange={(ids) =>
                    setValue(key, ids[0] ?? (key === "imageDesktop" ? "" : null), {
                      shouldDirty: true,
                    })
                  }
                />
                {values[key] && media[values[key]!] && (
                  <>
                    <p>
                      {media[values[key]!].width} × {media[values[key]!].height} ·{" "}
                      {media[values[key]!].mime}
                    </p>
                    <img
                      src={media[values[key]!].url}
                      alt={"Xem ảnh " + label}
                      style={{
                        width: "100%",
                        maxWidth: 480,
                        height: 200,
                        objectFit: "cover",
                        objectPosition: `${values.focalX}% ${values.focalY}%`,
                      }}
                    />
                  </>
                )}
              </section>
            ))}
            {desktop && (desktop.width < 1920 || desktop.height < 900) && (
              <p role="status">Ảnh desktop nhỏ hơn khuyến nghị 1920×900; vẫn có thể lưu.</p>
            )}
            {mediaError && <p role="alert">{mediaError}</p>}
            {pending && !mediaError && <p>Đang đọc kích thước ảnh…</p>}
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
          </Card>
          <Card>
            <h2>Xuất bản</h2>
            <label className="a-field">
              <input type="checkbox" {...register("active")} />
              Đang hoạt động
            </label>
            <label className="a-field">
              Vị trí
              <input type="number" min={0} {...register("position", { valueAsNumber: true })} />
            </label>
            <label className="a-field">
              Mã theo dõi
              <input {...register("trackingKey")} />
            </label>
            <label className="a-field">
              Bắt đầu xuất bản
              <input type="datetime-local" {...register("publishAt")} />
            </label>
            <label className="a-field">
              Hết hạn
              <input type="datetime-local" {...register("expireAt")} />
            </label>
            <p>Thời gian theo múi giờ của thiết bị, lưu dưới dạng UTC.</p>
          </Card>
        </fieldset>
        {initial.id && (
          <Card>
            <h2>Thông tin máy chủ</h2>
            <p>
              Phiên bản: {initial.revision} · Tạo: {initial.createdAt} · Cập nhật:{" "}
              {initial.updatedAt}
            </p>
            <p>
              Người tạo: {initial.createdBy ?? "—"} · Người cập nhật: {initial.updatedBy ?? "—"}
            </p>
            {initial.archivedAt && (
              <p>
                Đã lưu trữ: {initial.archivedAt}. Khôi phục có thể xuất bản ngay theo trạng thái và
                lịch.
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
    [error, setError] = useState(""),
    [ready, setReady] = useState(!id);
  const readable = can(session, "homepage", "view"),
    writable = can(session, "homepage", id || row ? "update" : "create");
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
      writable={writable}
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
