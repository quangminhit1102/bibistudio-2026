import { PreferenceForm } from "../../shared/forms/preference-form";
import { useQueryClient } from "@tanstack/react-query";
import { useAdmin, useRecord, useRole } from "../../services/context";
import { can } from "../../accounts/permissions";
import { Card, ErrorState, PageTitle, Skeleton, useNotice } from "../../shared/ui/primitives";
import { saveSetting } from "../service";
import { GeneralVat } from "../../erp/GeneralVat";
import { site } from "@/platform/site";
export default function Preferences() {
  const { session } = useAdmin();
  if (session?.kind !== "http") return <DemoSettings />;
  return (
    <section className="erp-panel">
      <PageTitle title="Cài đặt chung" />
      <Card>
        <h2>BiBi Studio</h2>
        <p>Email liên hệ</p>
        <strong>{site.contact.email}</strong>
        <p>Địa chỉ công ty</p>
        <strong>{site.company?.address ?? "Chưa nhập"}</strong>
      </Card>
      <Card>
        <h2>Thuế giá trị gia tăng</h2>
        <GeneralVat />
      </Card>
    </section>
  );
}
function DemoSettings() {
  const runtime = useAdmin(),
    role = useRole(),
    query = useRecord("settings", "general"),
    cache = useQueryClient(),
    notify = useNotice();
  return (
    <>
      <PageTitle title="Cài đặt chung" description="Thông tin liên hệ và tùy chọn của studio." />
      {query.isPending ? (
        <Skeleton />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        query.data && (
          <Card>
            {can(runtime.session, "settings", "update", role.data) ? (
              <PreferenceForm
                key={query.data.revision}
                fields={[
                  { key: "studioName", label: "Tên studio", type: "text", required: true },
                  { key: "email", label: "Email liên hệ", type: "email", required: true },
                ]}
                initial={query.data.values}
                onSave={async (values) => {
                  await saveSetting(
                    runtime.store,
                    runtime.session,
                    "general",
                    { ...query.data!.values, ...values, language: "vi" },
                    query.data!.revision,
                  );
                  await cache.invalidateQueries({ queryKey: ["bibi-admin", "settings"] });
                  notify("Đã lưu cài đặt.");
                }}
              />
            ) : (
              <p>Bạn có quyền xem cài đặt.</p>
            )}
          </Card>
        )
      )}
    </>
  );
}
