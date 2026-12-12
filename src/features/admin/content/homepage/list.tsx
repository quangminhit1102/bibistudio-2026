import { useEffect, useMemo, useRef, useState, useId } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import type {
  HeroSlideDto,
  HeroStatus,
  PageBlockDto,
} from "../../../../../backend/src/homepage/contracts";
import { AdminHttpError } from "@/lib/admin-http";
import { can } from "../../accounts/permissions";
import { useAdmin } from "../../services/context";
import type { DemoSession, ListResult } from "../../services/contracts";
import { DataTable, type TableState } from "../../shared/tables/data-table";
import { Button, PageTitle, ConfirmDialog } from "../../shared/ui/primitives";
import {
  createHomepageClient,
  HOME_HERO_BLOCK_ID,
  type HomepageClient,
  type SlideQuery,
  type BulkAction,
} from "./service";
const labels: Record<HeroStatus | "all", string> = {
  all: "Tất cả",
  active: "Đang hoạt động",
  inactive: "Đã tắt",
  scheduled: "Đã lên lịch",
  expired: "Đã hết hạn",
  archived: "Đã lưu trữ",
};
function status(row: HeroSlideDto): HeroStatus {
  if (row.archivedAt) return "archived";
  if (!row.active) return "inactive";
  const now = Date.now();
  if (row.expireAt && Date.parse(row.expireAt) <= now) return "expired";
  if (row.publishAt && Date.parse(row.publishAt) > now) return "scheduled";
  return "active";
}
const date = (value: string | null) =>
  value ? new Date(value).toLocaleString("vi-VN") : "Chưa đặt";
const initial: TableState = {
  page: 1,
  pageSize: 20,
  search: "",
  filters: { status: "all" },
  sort: { field: "position", direction: "asc" },
};
function OrderInput({
  title,
  value,
  disabled,
  total,
  onCommit,
}: {
  title: string;
  value: string;
  disabled: boolean;
  total: number | undefined;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      aria-label={"Vị trí " + title}
      type="number"
      min={1}
      max={total}
      disabled={disabled}
      value={draft}
      style={{ width: 72 }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => onCommit(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCommit(draft);
        }
      }}
    />
  );
}
export function HeroList({
  client,
  session,
}: {
  client: HomepageClient | null;
  session: DemoSession | null;
}) {
  const [state, setState] = useState(initial),
    [result, setResult] = useState<ListResult<HeroSlideDto>>({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    }),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<unknown>(),
    [reload, setReload] = useState(0),
    [block, setBlock] = useState<PageBlockDto>(),
    [blockError, setBlockError] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null),
    [selection, setSelection] = useState<Record<string, boolean>>({}),
    [drafts, setDrafts] = useState<Record<string, string>>({}),
    [importStatus, setImportStatus] = useState<{
      available: boolean;
      eligible: boolean;
      slideCount: number;
    } | null>(null),
    [confirm, setConfirm] = useState<{
      title: string;
      description?: string;
      run: () => Promise<void>;
    } | null>(null);
  const saving = useRef(false),
    dragging = useRef(""),
    mounted = useRef(true),
    view = can(session, "hero", "view"),
    update = can(session, "hero", "update"),
    create = can(session, "hero", "create"),
    publish = can(session, "hero", "publish"),
    remove = can(session, "hero", "delete");
  const orderHint = useId(),
    ordering =
      !state.search.trim() &&
      state.filters.status === "all" &&
      state.sort?.field === "position" &&
      state.sort.direction === "asc",
    canOrder = update && ordering && !busy;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setImportStatus(null);
    if (!view || !client) return;
    const controller = new AbortController();
    client.getDefaultImport(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setImportStatus(value);
      },
      () => {},
    );
    return () => controller.abort();
  }, [client, view, create, update, session, reload]);
  useEffect(() => {
    setBlock(undefined);
    setBlockError(false);
    if (!view || !publish || !client) return;
    let cancelled = false;
    client.getBlock(HOME_HERO_BLOCK_ID).then(
      (value) => {
        if (!cancelled) setBlock(value);
      },
      () => {
        if (!cancelled) setBlockError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, view, publish, reload]);
  useEffect(() => {
    if (!view || !client) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    client
      .listSlides(
        {
          blockId: HOME_HERO_BLOCK_ID,
          page: state.page,
          pageSize: state.pageSize,
          search: state.search,
          status: state.filters.status as SlideQuery["status"],
          sort: state.sort as SlideQuery["sort"],
        },
        controller.signal,
      )
      .then(
        (data) => {
          if (!controller.signal.aborted) setResult(data);
        },
        (e) => {
          if (!controller.signal.aborted) setError(e);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, view, session, state, reload]);
  const change = (next: TableState) => {
    if (saving.current) return;
    setState(next);
    setSelection({});
  };
  const refresh = () => {
    if (saving.current) return;
    setDrafts({});
    setSelection({});
    setNotice(null);
    setReload((n) => n + 1);
  };
  async function run(action: () => Promise<string | void>) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const message = await action();
      if (mounted.current) {
        setDrafts({});
        setSelection({});
        setNotice({ text: message || "Đã lưu thay đổi.", error: false });
        setReload((n) => n + 1);
      }
    } catch (e) {
      if (mounted.current)
        setNotice({
          text:
            e instanceof AdminHttpError && e.status === 409
              ? "Dữ liệu đã thay đổi. Thao tác chưa được lưu; vui lòng tải lại và thử lại."
              : e instanceof Error
                ? e.message
                : "Không thể lưu thay đổi.",
          error: true,
        });
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function move(
    id: string,
    destination: { position: number } | { targetId: string } | { offset: number },
  ) {
    if (
      !client ||
      !canOrder ||
      saving.current ||
      ("targetId" in destination && destination.targetId === id)
    )
      return;
    void run(async () => {
      const snapshot = await client.listAllSlideIds(HOME_HERO_BLOCK_ID),
        ids = [...snapshot.ids],
        from = ids.indexOf(id),
        to =
          "offset" in destination
            ? from + destination.offset
            : "position" in destination
              ? destination.position
              : ids.indexOf(destination.targetId);
      if (from < 0 || !Number.isInteger(to) || to < 0 || to >= ids.length)
        throw new Error("Vị trí không hợp lệ. Vui lòng tải lại.");
      if (from === to) return;
      ids.splice(from, 1);
      ids.splice(to, 0, id);
      const positions = new Map(ids.map((value, index) => [value, index]));
      if (mounted.current)
        setResult((current) => ({
          ...current,
          items: current.items
            .map((row) => ({ ...row, position: positions.get(row.id) ?? row.position }))
            .sort((a, b) =>
              state.sort?.field === "position"
                ? (a.position - b.position) * (state.sort.direction === "desc" ? -1 : 1)
                : 0,
            ),
        }));
      await client.reorderSlides({
        blockId: HOME_HERO_BLOCK_ID,
        revision: snapshot.blockRevision,
        ids,
      });
      return (
        "Đã chuyển " +
        (result.items.find((row) => row.id === id)?.title ?? id) +
        " tới vị trí " +
        (to + 1) +
        "."
      );
    });
  }
  function manual(row: HeroSlideDto, value: string) {
    if (!canOrder) return;
    if (value === String(row.position + 1)) return;
    setDrafts((current) => ({ ...current, [row.id]: value }));
    move(row.id, { position: Number(value) - 1 });
  }
  async function bulk(action: BulkAction) {
    if (!client) return;
    await run(async () => {
      const records = result.items
        .filter((row) => selection[row.id])
        .map(({ id, revision }) => ({ id, revision }));
      if (!records.length) return;
      const response = await client.bulkSlides(action, records);
      const text = `${response.updated} thành công; ${response.failures.length} thất bại.${response.failures.map((f) => " " + (result.items.find((row) => row.id === f.id)?.title ?? f.id) + ": " + f.message).join("")}`;
      if (response.failures.length) {
        if (mounted.current) {
          setSelection(Object.fromEntries(response.failures.map((f) => [f.id, true])));
          setReload((n) => n + 1);
        }
        throw new Error(text);
      }
      return text;
    });
  }
  const columns: ColumnDef<HeroSlideDto, unknown>[] = [
    {
      id: "image",
      header: "Ảnh",
      enableSorting: false,
      cell: ({ row: { original: row } }) => {
        const src = /^\/(?!\/)/.test(row.imageDesktop)
          ? row.imageDesktop
          : /^[a-f\d-]{36}$/i.test(row.imageDesktop)
            ? "/api/media/" + row.imageDesktop
            : null;
        return src ? (
          <img src={src} alt="" width={96} height={54} style={{ objectFit: "cover" }} />
        ) : (
          "Chưa có ảnh"
        );
      },
    },
    {
      accessorKey: "title",
      header: "Tiêu đề",
      cell: ({ row }) => (
        <a href={"/admin/homepage/hero/" + encodeURIComponent(row.original.id) + "/edit"}>
          {row.original.title}
        </a>
      ),
    },
    { id: "status", header: "Trạng thái", cell: ({ row }) => labels[status(row.original)] },
    {
      accessorKey: "publishAt",
      header: "Xuất bản",
      cell: ({ row }) => date(row.original.publishAt),
    },
    { accessorKey: "expireAt", header: "Hết hạn", cell: ({ row }) => date(row.original.expireAt) },
    {
      accessorKey: "position",
      header: "Thứ tự",
      cell: ({ row: { original: row } }) => (
        <div className="a-actions">
          <Button
            disabled={!canOrder || row.position <= 0}
            aria-label={"Lên " + row.title}
            onClick={() => move(row.id, { offset: -1 })}
          >
            ↑
          </Button>
          <OrderInput
            title={row.title}
            total={ordering ? result.total : undefined}
            disabled={!canOrder}
            value={drafts[row.id] ?? String(row.position + 1)}
            onCommit={(value) => manual(row, value)}
          />
          <Button
            disabled={!canOrder || row.position >= result.total - 1}
            aria-label={"Xuống " + row.title}
            onClick={() => move(row.id, { offset: 1 })}
          >
            ↓
          </Button>
        </div>
      ),
    },
    {
      id: "actions",
      header: "Thao tác",
      enableSorting: false,
      cell: ({ row: { original: row } }) => (
        <div className="a-actions">
          <Button
            disabled={!create || busy}
            aria-label={"Nhân bản " + row.title}
            onClick={() =>
              void run(async () => {
                await client!.duplicateSlide(row.id, row.revision);
              })
            }
          >
            Nhân bản
          </Button>
          <Button
            disabled={!update || busy}
            aria-label={(row.archivedAt ? "Khôi phục " : "Lưu trữ ") + row.title}
            onClick={() =>
              void run(async () => {
                await (row.archivedAt ? client!.restoreSlide : client!.archiveSlide)(
                  row.id,
                  row.revision,
                );
              })
            }
          >
            {row.archivedAt ? "Khôi phục" : "Lưu trữ"}
          </Button>
          <Button
            hidden={!remove}
            disabled={busy}
            aria-label={"Xóa " + row.title}
            onClick={() =>
              setConfirm({
                title: "Xóa vĩnh viễn trang chiếu?",
                run: () =>
                  run(async () => {
                    await client!.deleteSlide(row.id, row.revision);
                  }),
              })
            }
          >
            Xóa
          </Button>
        </div>
      ),
    },
  ];
  if (!view) return <p role="alert">Bạn không có quyền xem Hero Slider.</p>;
  if (!client)
    return <p role="alert">Hero Slider cần kết nối API máy chủ; không lưu trong trình duyệt.</p>;
  return (
    <>
      <PageTitle
        title="Hero Slider"
        description="Quản lý các trang chiếu trên trang chủ."
        actions={
          <>
            {publish && (
              <Button
                role="switch"
                aria-label="Hero trang chủ"
                aria-checked={block?.enabled ?? false}
                disabled={busy || !block}
                onClick={() =>
                  void run(async () => {
                    if (!block) return;
                    const saved = await client.updateBlock(
                      block.id,
                      {
                        settings: block.settings,
                        position: block.position,
                        enabled: !block.enabled,
                      },
                      block.revision,
                    );
                    setBlock(saved);
                    return saved.enabled ? "Đã bật Hero trang chủ." : "Đã tắt Hero trang chủ.";
                  })
                }
              >
                {!block
                  ? "Đang tải trạng thái Hero…"
                  : block.enabled
                    ? "Tắt Hero trang chủ"
                    : "Bật Hero trang chủ"}
              </Button>
            )}
            {importStatus?.available && importStatus.eligible && (
              <Button
                disabled={busy || loading || !create || !publish}
                title={!create || !publish ? "Cần quyền Tạo và Xuất bản." : undefined}
                onClick={() =>
                  setConfirm({
                    title: "Nhập hero mặc định?",
                    description: `Tạo ${importStatus.slideCount} trang chiếu mặc định, đặt bố cục Classic cùng toàn bộ cài đặt mặc định và bật khối Hero trên trang chủ. Nếu đã xóa hết trang chiếu trước đó, thao tác này sẽ nhập lại các trang chiếu mặc định.`,
                    run: () =>
                      run(async () => {
                        try {
                          const imported = await client.importDefaults();
                          setState(initial);
                          return `Đã nhập ${imported.imported} trang chiếu mặc định và bật bố cục Classic.`;
                        } finally {
                          setImportStatus(null);
                        }
                      }),
                  })
                }
              >
                Nhập hero mặc định
              </Button>
            )}
            {create && (
              <a className="a-btn a-btn-primary a-btn-md" href="/admin/homepage/hero/create">
                Thêm trang chiếu
              </a>
            )}
          </>
        }
      />
      {notice && <p role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {blockError && (
        <p role="alert">
          Không thể tải trạng thái Hero. <Button onClick={refresh}>Thử lại trạng thái Hero</Button>
        </p>
      )}
      <div className="a-toolbar a-filter-toolbar">
        <label>
          Trạng thái{" "}
          <select
            aria-label="Trạng thái"
            disabled={busy}
            value={state.filters.status}
            onChange={(e) => change({ ...state, page: 1, filters: { status: e.target.value } })}
          >
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button disabled={busy} onClick={refresh}>
          Tải lại
        </Button>
        {!publish && (
          <p className="a-compose-hint">Cần quyền Xuất bản để bật, tắt hoặc nhập hero mặc định.</p>
        )}
        {(["enable", "disable", "delete"] as const)
          .filter((action) => action !== "delete" || remove)
          .map((action) => (
            <Button
              key={action}
              disabled={
                busy ||
                !Object.values(selection).some(Boolean) ||
                !(action === "delete" ? remove : publish)
              }
              onClick={() =>
                action === "delete"
                  ? setConfirm({
                      title: "Xóa vĩnh viễn các trang chiếu đã chọn?",
                      run: () => bulk(action),
                    })
                  : void bulk(action)
              }
            >
              {action === "enable"
                ? "Bật đã chọn"
                : action === "disable"
                  ? "Tắt đã chọn"
                  : "Xóa đã chọn"}
            </Button>
          ))}
      </div>
      {update && (
        <p id={orderHint}>
          {ordering
            ? "Dùng phím ↑/↓ trên hàng để đổi thứ tự."
            : "Xóa bộ lọc và tìm kiếm; sắp xếp Thứ tự tăng dần để đổi vị trí."}
        </p>
      )}
      <DataTable
        columns={columns}
        result={result}
        state={state}
        onStateChange={change}
        loading={loading}
        error={error}
        onRetry={refresh}
        selection={selection}
        onSelectionChange={(next) => {
          if (!saving.current) setSelection(next);
        }}
        rowProps={(row) => ({
          "aria-describedby": update ? orderHint : undefined,
          tabIndex: canOrder ? 0 : undefined,
          draggable: canOrder,
          onKeyDown: (e) => {
            if (e.target !== e.currentTarget || !canOrder) return;
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const offset = e.key === "ArrowUp" ? -1 : 1;
              if (row.position + offset >= 0 && row.position + offset < result.total)
                move(row.id, { offset });
            }
          },
          onDragStart: (e) => {
            if (!canOrder) {
              e.preventDefault();
              return;
            }
            dragging.current = row.id;
            e.dataTransfer.setData("text/plain", row.id);
            e.dataTransfer.effectAllowed = "move";
          },
          onDragOver: (e) => {
            if (canOrder) e.preventDefault();
          },
          onDrop: (e) => {
            e.preventDefault();
            if (canOrder && dragging.current) {
              const id = dragging.current;
              dragging.current = "";
              move(id, { targetId: row.id });
            }
          },
          onDragEnd: () => {
            dragging.current = "";
          },
        })}
      />
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title ?? "Xác nhận"}
        description={confirm?.description ?? "Không thể hoàn tác thao tác xóa."}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          await confirm?.run();
        }}
      />
    </>
  );
}
export default function HomepageHeroList() {
  const { http, session } = useAdmin(),
    client = useMemo(() => (http ? createHomepageClient(http) : null), [http]);
  return <HeroList key={session?.userId} client={client} session={session} />;
}
