import { afterEach, expect, test, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminProvider } from "../../src/features/admin/services/context";
import { createHttpAuthService } from "../../src/features/admin/accounts/auth/http-service";
import { createAdminHttp } from "../../src/lib/admin-http";
import Visitors from "../../src/features/admin/analytics/pages/visitors";
import { ServerVisitorDetail } from "../../src/features/admin/analytics/server-visitors";
import { profile, grant, json, immediateLock } from "./helpers/http-client";
import { resolveVisitorWindow } from "../../backend/src/visitors/date-window";
afterEach(() => vi.useRealTimers());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({ view: "visitors" }),
  useBlocker: () => ({ status: "idle" }),
  Link: ({ children }: React.PropsWithChildren) => <a>{children}</a>,
}));
vi.mock("../../src/features/admin/shared/charts/chart", () => ({
  default: ({ label }: { label: string }) => <figure aria-label={label} />,
}));
test("visitor page displays API data and product interests without fixture timelines or mutation controls", async () => {
  localStorage.clear();
  const v = {
    id: "server-visitor",
    anonymousId: "KH-123",
    ipAddress: "2606:4700:4700::1111",
    ipStatus: "verified",
    country: null,
    city: null,
    deviceType: "mobile",
    operatingSystem: "Android",
    browser: "Chrome",
    firstSeenAt: "2026-11-04T00:00:00Z",
    lastSeenAt: "2026-11-04T00:00:00Z",
    sessionCount: 1,
    distinctPageCount: 1,
  };
  const paths: string[] = [];
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input) => {
      const url = new URL(String(input));
      paths.push(url.pathname + url.search);
      if (url.pathname.endsWith("refresh")) return json(grant("memory-user"));
      if (url.pathname.endsWith("profile")) return json(profile);
      if (url.pathname.endsWith("filter-options"))
        return json({
          deviceTypes: ["mobile"],
          browsers: ["Chrome"],
          operatingSystems: ["Android"],
          products: [{ slug: "a", name: "Sổ máy chủ" }],
        });
      if (url.pathname.endsWith("report"))
        return json({
          totalVisitors: 1,
          totalSessions: 1,
          totalInterestedVisitors: 1,
          totalProducts: 1,
          window: resolveVisitorWindow(
            { from: url.searchParams.get("from")!, to: url.searchParams.get("to")! },
            new Date(),
          ),
          bucketUnit: "day",
          series: [{ startUtc: "2026-11-04T00:00:00Z", label: "04/11/2026", sessions: 1 }],
          products: [{ slug: "a", name: "Sổ máy chủ", interestedVisitors: 1 }],
        });
      if (url.pathname.endsWith("session-history"))
        return json({
          items: [
            {
              id: "server-session",
              visitorId: v.id,
              startedAt: v.firstSeenAt,
              lastReceivedAt: v.lastSeenAt,
              landingPath: "/products/a",
              lastReceivedPath: "/products/a",
              distinctPageCount: 1,
              truncated: true,
              pages: [
                {
                  path: "/products/a",
                  firstReceivedAt: v.firstSeenAt,
                  lastReceivedAt: v.lastSeenAt,
                },
              ],
              products: [
                {
                  slug: "a",
                  name: "Sổ máy chủ",
                  firstReceivedAt: v.firstSeenAt,
                  lastReceivedAt: v.lastSeenAt,
                },
              ],
            },
          ],
          nextCursor: null,
        });
      if (url.pathname.endsWith(v.id)) return json(v);
      return json({ items: [v], total: 1, page: 1, pageSize: 20 });
    },
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <Visitors />
      </AdminProvider>
    </QueryClientProvider>,
  );
  expect((await screen.findAllByText("2606:4700:4700::1111")).length).toBeGreaterThan(0);
  expect(screen.queryByText("ID khách")).not.toBeInTheDocument();
  expect(screen.queryByText("Nhật ký cPanel")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Phạm vi nhật ký")).not.toBeInTheDocument();
  expect(screen.getAllByText("Chưa xác định").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: /Xóa|Thêm mới/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Sản phẩm quan tâm")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Khoảng ngày" }));
  fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2026-11-01" } });
  fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2026-11-13" } });
  fireEvent.click(screen.getByRole("button", { name: "Áp dụng" }));
  await screen.findByRole("option", { name: "Di động" });
  fireEvent.change(screen.getByLabelText("Thiết bị"), { target: { value: "mobile" } });
  await vi.waitFor(() => {
    for (const prefix of [
      "/api/customer-access?",
      "/api/customer-access/report?",
      "/api/customer-access/filter-options?",
    ]) {
      expect(
        paths.some(
          (path) =>
            path.startsWith(prefix) &&
            path.includes("from=2026-11-01") &&
            path.includes("to=2026-11-13") &&
            path.includes("deviceType=mobile"),
        ),
      ).toBe(true);
    }
  });
  fireEvent.click((await screen.findAllByRole("button", { name: "Chi tiết khách 1" }))[0]);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("link", { name: "Sổ máy chủ" })).toBeInTheDocument();
  expect(within(dialog).getByText("Các trang đã ghi nhận")).toBeInTheDocument();
  expect(within(dialog).getByText(/Đã đạt giới hạn/)).toBeInTheDocument();
  expect(within(dialog).queryByText(/Phiên trước|Phiên sau/)).not.toBeInTheDocument();
  view.unmount();
  query.clear();
});

test.each(["2026-11-01T00:00:00+07:00", "2026-11-30T23:59:00+07:00"])(
  "changing date window aborts old list and never displays its late response at %s",
  async (now) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    let finishOld!: (response: Response) => void;
    let oldSignal: AbortSignal | undefined;
    const visitor = (ip: string) => ({
      id: ip,
      anonymousId: "internal",
      ipAddress: ip,
      ipStatus: "verified",
      country: null,
      city: null,
      deviceType: "desktop",
      operatingSystem: "Windows",
      browser: "Edge",
      firstSeenAt: "2026-11-01T00:00Z",
      lastSeenAt: "2026-11-01T00:00Z",
      sessionCount: 1,
      distinctPageCount: 1,
    });
    const client = createAdminHttp({
      origin: "http://localhost",
      refreshLock: immediateLock,
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("refresh")) return json(grant("memory-user"));
        if (url.pathname.endsWith("profile")) return json(profile);
        if (url.pathname.endsWith("filter-options"))
          return json({ deviceTypes: [], browsers: [], operatingSystems: [], products: [] });
        if (url.pathname.endsWith("report"))
          return json({
            totalVisitors: 1,
            totalSessions: 1,
            totalInterestedVisitors: 0,
            totalProducts: 0,
            window: resolveVisitorWindow(
              { from: url.searchParams.get("from")!, to: url.searchParams.get("to")! },
              new Date(),
            ),
            bucketUnit: "day",
            products: [],
            series: [{ startUtc: "2026-11-01T00:00:00Z", label: "01/11/2026", sessions: 1 }],
          });
        if (
          url.searchParams.get("from") !== "2026-11-01" ||
          url.searchParams.get("to") !== "2026-11-13"
        ) {
          oldSignal = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            finishOld = resolve;
          });
        }
        return json({ items: [visitor("8.8.8.8")], total: 1, page: 1, pageSize: 20 });
      },
    });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={query}>
        <AdminProvider authFactory={() => createHttpAuthService({ client })}>
          <Visitors />
        </AdminProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Khoảng ngày" }));
    await vi.waitFor(() => expect(finishOld).toBeTypeOf("function"));
    fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2026-11-13" } });
    fireEvent.click(screen.getByRole("button", { name: "Áp dụng" }));
    await screen.findAllByText("8.8.8.8");
    expect(oldSignal?.aborted).toBe(true);
    finishOld(json({ items: [visitor("1.1.1.1")], total: 1, page: 1, pageSize: 20 }));
    await vi.waitFor(() => expect(screen.queryByText("1.1.1.1")).not.toBeInTheDocument());
    view.unmount();
    query.clear();
  },
);

test("cursor load retries without losing existing expanded sessions and deduplicates IDs", async () => {
  const session = (id: string) => ({
    id,
    visitorId: "visitor",
    startedAt: "2026-11-01T01:00Z",
    lastReceivedAt: "2026-11-01T01:10Z",
    landingPath: "/",
    lastReceivedPath: "/",
    distinctPageCount: 1,
    truncated: false,
    pages: [
      { path: "/", firstReceivedAt: "2026-11-01T01:00Z", lastReceivedAt: "2026-11-01T01:10Z" },
    ],
    products: [],
  });
  let retries = 0;
  const cursors: (string | null)[] = [];
  const client = createAdminHttp({
    origin: "http://localhost",
    refreshLock: immediateLock,
    fetch: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("refresh")) return json(grant("memory-user"));
      if (url.pathname.endsWith("profile")) return json(profile);
      if (url.pathname.endsWith("session-history")) {
        const cursor = url.searchParams.get("cursor");
        cursors.push(cursor);
        if (!cursor) return json({ items: [session("one")], nextCursor: "cursor-one" });
        if (!retries++) throw new Error("Temporary network failure");
        return json({ items: [session("one"), session("two")], nextCursor: null });
      }
      return json({
        id: "visitor",
        ipAddress: "",
        deviceType: "desktop",
        operatingSystem: "Windows",
        browser: "Edge",
        sessionCount: 2,
        distinctPageCount: 1,
      });
    },
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={query}>
      <AdminProvider authFactory={() => createHttpAuthService({ client })}>
        <ServerVisitorDetail id="visitor" scope={{ from: "2026-11-01", to: "2026-11-13" }} />
      </AdminProvider>
    </QueryClientProvider>,
  );
  const more = await screen.findByRole("button", { name: "Xem thêm phiên" });
  expect(view.container.querySelectorAll("details[open]")).toHaveLength(1);
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
  await vi.waitFor(() =>
    expect(view.container.querySelectorAll(".a-visitor-session-panel")).toHaveLength(2),
  );
  expect(view.container.querySelectorAll("details[open]")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Xem thêm phiên" })).not.toBeInTheDocument();
  expect(cursors).toEqual([null, "cursor-one", "cursor-one"]);
  view.unmount();
  query.clear();
});
