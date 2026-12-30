import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { customerKinds } from "../../customers/fields";
import { Button, Card, Field, PageTitle } from "../../shared/ui/primitives";
import {
  fields,
  labels,
  reasonError,
  states,
  type Detail,
  type Editable,
  type Intent,
  type Preview,
} from "./api";

function show(field: string, value: string | number | boolean | null) {
  if (value === null || value === "") return "Chưa cung cấp";
  if (field === "kind") return customerKinds.find((k) => k.value === value)?.label;
  if (typeof value === "boolean") return value ? "Có" : "Không";
  return value;
}

type ReviewProps = {
  preview: Preview;
  intent: Intent;
  customer?: Detail;
  busy: boolean;
  saving: boolean;
  reason: string;
  setReason: (reason: string) => void;
  onConfirm: (separateReason?: string) => void;
  onBack: () => void;
};
export function CustomerReview({
  preview,
  intent,
  customer,
  busy,
  saving,
  reason,
  setReason,
  onConfirm,
  onBack,
}: ReviewProps) {
  const [separate, setSeparate] = useState(false);
  const [touched, setTouched] = useState(false);
  const blocked = preview.blockers.length > 0 || !preview.changes.length;
  const duplicates = preview.duplicates.length > 0;
  const needsReason = duplicates && !intent.keepSeparate;
  const error = reasonError(reason);
  return (
    <>
      <PageTitle
        title="Xem lại"
        description={
          (customer?.code ?? "Mã sẽ được cấp sau khi lưu") +
          " · " +
          (intent.changes.name ?? customer?.name) +
          " · " +
          states[customer?.state ?? "active"][0]
        }
      />
      <Card>
        <h2>Thông tin thay đổi</h2>
        <dl>
          {preview.changes.map(({ field, before, after }) => (
            <div key={field}>
              <dt>{labels[field]}</dt>
              <dd>
                {customer && <>{show(field, before)} → </>}
                {show(field, after)}
              </dd>
            </div>
          ))}
        </dl>
        {intent.reason && <p>Lý do: {intent.reason}</p>}
        <p>Thông tin và VAT chỉ áp dụng cho phiếu mới. Không thay đổi phiếu cũ.</p>
        {preview.blockers.map((b) => (
          <p key={b.code} role="alert" className="a-error">
            {b.message}
          </p>
        ))}
      </Card>
      {duplicates && (
        <Card>
          <h2>Có khách hàng trùng thông tin</h2>
          {preview.duplicates.map((d) => (
            <div key={d.id}>
              <Link
                to="/admin/erp/customers/$id"
                params={{ id: d.id }}
                target="_blank"
                rel="noopener noreferrer"
              >
                {d.code} · {d.name} · {states[d.state][0]}
              </Link>
              {d.state === "inactive" && (
                <p>
                  Hồ sơ vẫn còn trong danh sách ở bộ lọc “Đã ngừng”. Mở hồ sơ để dùng lại nếu đây là
                  cùng khách hàng.
                </p>
              )}
            </div>
          ))}
          {!blocked &&
            (needsReason ? (
              <>
                <label className="erp-choice">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={separate}
                    onChange={(e) => setSeparate(e.target.checked)}
                  />{" "}
                  Vẫn lưu riêng
                </label>
                {separate && (
                  <Field label="Lý do lưu riêng" required error={touched ? error : undefined}>
                    <textarea
                      required
                      disabled={busy}
                      value={reason}
                      onBlur={() => setTouched(true)}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </Field>
                )}
              </>
            ) : (
              <p>Vẫn lưu riêng, không gộp hồ sơ.</p>
            ))}
        </Card>
      )}
      <div className="erp-tools">
        <Button autoFocus disabled={busy} onClick={onBack}>
          Quay lại
        </Button>
        {!blocked &&
          (needsReason ? (
            <Button
              variant="primary"
              disabled={busy || !separate || !!error}
              onClick={() => onConfirm(reason.trim())}
            >
              Xem lại
            </Button>
          ) : (
            <Button variant="primary" disabled={busy} onClick={() => onConfirm()}>
              {saving ? "Đang lưu…" : customer ? "Lưu thay đổi" : "Lưu khách hàng"}
            </Button>
          ))}
      </div>
    </>
  );
}

export function CompareEdits({
  latest,
  changes,
  selected,
  setSelected,
  onApply,
}: {
  latest: Detail;
  changes: Partial<Editable>;
  selected: (keyof Editable)[];
  setSelected: (selected: (keyof Editable)[]) => void;
  onApply: () => void;
}) {
  return (
    <Card>
      <h2>Khách đã được cập nhật.</h2>
      <p>
        So sánh với phiên bản {latest.revision}. Chọn trường muốn giữ từ bản đang sửa. Trường không
        chọn dùng bản mới.
      </p>
      {fields
        .filter((k) => k in changes)
        .map((k) => (
          <div key={k}>
            <label className="erp-choice">
              <input
                type="checkbox"
                disabled={latest.lockedFields.includes(k)}
                checked={selected.includes(k)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, k] : selected.filter((v) => v !== k))
                }
              />
              {labels[k]}
              {latest.lockedFields.includes(k) && " · Đã khóa"}
            </label>
            <dl>
              <div>
                <dt>Bản mới</dt>
                <dd>{show(k, latest[k] ?? null)}</dd>
              </div>
              <div>
                <dt>Đang sửa</dt>
                <dd>{show(k, changes[k] ?? null)}</dd>
              </div>
            </dl>
          </div>
        ))}
      <Button onClick={onApply}>Áp dụng lựa chọn</Button>
    </Card>
  );
}
