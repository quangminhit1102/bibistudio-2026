import { NotificationSummary } from "../../notifications/header-menu";
import { BusinessCutover } from "../../shell/cutover";
import { useContext } from "react";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useAnalytics } from "../../analytics/hooks";
import { businessRange } from "../../sales/slip-aggregate";
import { PageTitle, Card, Badge, ErrorState, Skeleton } from "../../shared/ui/primitives";
import { Kpi, ChartCard, DateFilter } from "../../shared/charts/blocks";
import { money, date } from "../../shared/lib/text";
import { useAdmin, useRole } from "../../services/context";
import { can } from "../../accounts/permissions";
import type { Resource } from "../../services/contracts";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { loadServerDashboard } from "../service";
import { moduleEnabled } from "../../modules";
import type { AdminModuleId } from "@/platform/site-contract";
/** A block about a module the site has switched off is left out, whatever the role. */
function Module({ id, children }: { id: AdminModuleId; children: ReactNode }) {
  if (useContext(BusinessCutover) && (id === "sales" || id === "inventory")) return null;
  return moduleEnabled(id) ? children : null;
}
function Access({ resource, children }: { resource: Resource; children: ReactNode }) {
  const runtime = useAdmin();
  const role = useRole();
  return can(runtime.session, resource, "view", role.data) ? children : null;
}
export default function Dashboard() {
  const runtime = useAdmin();
  const server = runtime.session?.kind === "http";
  const live = useQuery({
    queryKey: ["bibi-admin", "http-dashboard", runtime.session?.userId],
    enabled: !!runtime.http && server,
    queryFn: ({ signal }) => {
      if (!runtime.http || runtime.session?.kind !== "http") throw new Error("Phiên không hợp lệ");
      return loadServerDashboard(runtime.http, runtime.session.principal, signal);
    },
  });
  const [anchor] = useState(() => new Date());
  const [range, setRange] = useState(() => businessRange("30", anchor));
  const cutover = useContext(BusinessCutover);
  const report = useAnalytics(range, true, cutover);
  return (
    <>
      <PageTitle title="Bảng điều khiển" description="Một góc nhìn rõ ràng về hoạt động studio." />
      {/* With a signed-in server session the range only filters purchase slips. */}
      {!cutover && (!server || moduleEnabled("sales")) && (
        <DateFilter
          value={range}
          onChange={setRange}
          resolvePreset={(p) => businessRange(p, anchor)}
          caption={
            server
              ? "Bộ lọc áp dụng cho phiếu mua hàng. Khách truy cập tổng hợp trong 90 ngày."
              : "Ngày theo giờ Việt Nam"
          }
        />
      )}
      {server && live.error && (
        <ErrorState error={live.error} onRetry={() => void live.refetch()} />
      )}
      {report.isPending ? (
        <Skeleton rows={8} />
      ) : report.error ? (
        <ErrorState error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        report.data &&
        (() => {
          const r = report.data,
            b = r.business!,
            prev = r.previousBusiness!,
            active = r.activeUsers;
          const categories = r.categorySales;
          return (
            <>
              <div className="a-kpis">
                <Module id="sales">
                  <Kpi
                    title="Doanh thu ghi nhận"
                    value={money(b.total)}
                    raw={b.total}
                    previous={prev.total}
                    description="Tổng phiếu đã lưu, chưa hủy trong kỳ. Không phải tiền đã thu; không tự tính thuế."
                  />
                </Module>
                <Module id="sales">
                  <Kpi
                    title="Phiếu mua hàng"
                    value={b.count}
                    raw={b.count}
                    previous={prev.count}
                    description="Phiếu đã lưu và chưa hủy trong khoảng ngày được chọn."
                  />
                </Module>
                <Module id="products">
                  <Kpi
                    title="Sản phẩm"
                    value={r.productCount}
                    description="Số bản ghi sản phẩm đang có, không bao gồm sách."
                  />
                </Module>
                <Module id="analytics">
                  <Kpi
                    title="Khách truy cập"
                    value={
                      server
                        ? (live.data?.visitors?.totalVisitors ?? "—")
                        : r.current.uniqueVisitors
                    }
                    raw={server ? undefined : r.current.uniqueVisitors}
                    previous={server ? undefined : r.previous.uniqueVisitors}
                    description={
                      server
                        ? "Trình duyệt ẩn danh được ghi nhận trong 90 ngày gần nhất."
                        : "Số anonymous visitor khác nhau có phiên bắt đầu trong kỳ."
                    }
                  />
                </Module>
                <Module id="accounts">
                  <Kpi
                    title={server ? "Tài khoản" : "Người dùng hoạt động"}
                    value={server ? (live.data?.accounts ?? "—") : active}
                    description={
                      server
                        ? "Tổng tài khoản trên máy chủ, gồm hoạt động và ngừng hoạt động."
                        : "Tài khoản quản trị hoạt động và có lastLogin trong kỳ."
                    }
                  />
                </Module>
                <Module id="sales">
                  <Kpi
                    title="Tỷ lệ chuyển đổi"
                    value="—"
                    description="Chưa có dữ liệu liên kết giữa khách truy cập và phiếu mua hàng."
                  />
                </Module>
              </div>
              <div className="a-dashboard-grid">
                <Module id="sales">
                  <ChartCard title="Doanh thu ghi nhận theo ngày" data={b.trend} />
                </Module>
                <Module id="sales">
                  <Access resource="sales">
                    <Card>
                      <div className="a-card-head">
                        <h2>Phiếu mua hàng gần đây</h2>
                        <Link className="a-btn a-btn-sm a-btn-ghost" to="/admin/sales/slips">
                          Xem tất cả →
                        </Link>
                      </div>
                      <div className="a-table-wrap">
                        <table className="a-table" style={{ minWidth: 300 }}>
                          <tbody>
                            {b.selected
                              .slice()
                              .sort((a, c) => c.createdAt.localeCompare(a.createdAt))
                              .slice(0, 6)
                              .map((o) => (
                                <tr key={o.id}>
                                  <td>
                                    <Link to={("/admin/sales/slips/" + o.number) as "/admin"}>
                                      <strong>{o.number}</strong>
                                      <small>{o.customerSnapshot.name}</small>
                                    </Link>
                                  </td>
                                  <td>{money(o.total)}</td>
                                  <td>
                                    <Badge
                                      tone={
                                        o.status === "saved"
                                          ? "success"
                                          : o.status === "void"
                                            ? "error"
                                            : "neutral"
                                      }
                                    >
                                      {o.status === "saved" ? "Đã lưu" : "Đã hủy"}
                                    </Badge>
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </Card>
                  </Access>
                </Module>
              </div>
              <div className="a-grid-2">
                <Module id="sales">
                  <ChartCard title="Phiếu mua hàng theo thời gian" data={b.countTrend} kind="bar" />
                </Module>
                <Module id="analytics">
                  {server ? (
                    <Card>
                      <h2>Sản phẩm được quan tâm</h2>
                      {live.isPending ? (
                        <Skeleton rows={2} />
                      ) : live.data?.visitors ? (
                        <>
                          <p>{live.data.visitors.totalSessions} phiên trong 90 ngày</p>
                          <ul>
                            {live.data.visitors.products.slice(0, 10).map((product) => (
                              <li key={product.slug}>
                                {product.name} · {product.interestedVisitors} khách
                              </li>
                            ))}
                          </ul>
                          {!live.data.visitors.products.length && (
                            <p>Chưa ghi nhận sản phẩm được quan tâm.</p>
                          )}
                        </>
                      ) : (
                        <p>Không có dữ liệu được phép xem.</p>
                      )}
                    </Card>
                  ) : (
                    <ChartCard
                      title="Khách truy cập theo ngày"
                      data={r.current.trend}
                      kind="line"
                    />
                  )}
                </Module>
                <Module id="sales">
                  <ChartCard
                    title="Giá trị sản phẩm ghi nhận theo nhóm"
                    data={categories}
                    kind="donut"
                  />
                </Module>
                {!server && (
                  <Module id="analytics">
                    <ChartCard title="Nguồn truy cập" data={r.current.sources} kind="donut" />
                  </Module>
                )}
                <Module id="sales">
                  <ChartCard
                    title="Sản phẩm bán nhiều"
                    data={b.byProduct
                      .slice()
                      .sort((a, c) => c.quantity - a.quantity)
                      .slice(0, 8)
                      .map((p) => ({ name: p.name, value: p.quantity }))}
                    kind="bar"
                  />
                </Module>
                <Module id="inventory">
                  <Access resource="products">
                    <Card>
                      <h2>Sản phẩm sắp hết hàng</h2>
                      <div className="a-table-wrap" style={{ marginTop: 18 }}>
                        <table className="a-table" style={{ minWidth: 300 }}>
                          <tbody>
                            {r.products
                              .filter((p) => p.stock < 35)
                              .slice(0, 6)
                              .map((p) => (
                                <tr key={p.id}>
                                  <td>
                                    <Link to={("/admin/products/" + p.id) as "/admin"}>
                                      {p.name}
                                    </Link>
                                  </td>
                                  <td>
                                    <Badge tone="warning">{p.stock} tồn</Badge>
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </Card>
                  </Access>
                </Module>
                {!server && (
                  <Access resource="audit">
                    <Card>
                      <h2>Hoạt động gần đây</h2>
                      <ol className="a-timeline" style={{ marginTop: 20 }}>
                        {r.activity
                          .slice(-5)
                          .reverse()
                          .map((a) => (
                            <li key={a.id}>
                              {a.action} · {a.resource}
                              <small>{date(a.createdAt)}</small>
                            </li>
                          ))}
                      </ol>
                      {!r.activity.length && (
                        <p style={{ marginTop: 18, color: "var(--a-muted)", fontSize: 12 }}>
                          Hoạt động chỉnh sửa sẽ xuất hiện ở đây.
                        </p>
                      )}
                    </Card>
                  </Access>
                )}
                <Access resource="notifications">
                  <NotificationSummary />
                </Access>
                <Access resource="analytics">
                  <Card>
                    <h2>Khách truy cập gần đây</h2>
                    {server ? (
                      <Link className="a-btn" to="/admin/analytics/visitors">
                        Xem khách truy cập trên máy chủ
                      </Link>
                    ) : (
                      <div className="a-table-wrap" style={{ marginTop: 16 }}>
                        <table className="a-table" style={{ minWidth: 300 }}>
                          <tbody>
                            {r.visitors
                              .slice()
                              .sort((a, c) => c.lastSeenAt.localeCompare(a.lastSeenAt))
                              .slice(0, 5)
                              .map((v) => (
                                <tr key={v.id}>
                                  <td>
                                    <Link to="/admin/analytics/visitors" search={{ visitor: v.id }}>
                                      {v.anonymousId}
                                    </Link>
                                  </td>
                                  <td>{v.deviceType}</td>
                                  <td>{v.country}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </Card>
                </Access>
              </div>
            </>
          );
        })()
      )}
    </>
  );
}
