/** Register implemented capabilities; new resources need rows, never new RBAC tables. */
const resources: Record<
  string,
  { label: string; actions: string[]; actionLabels?: Record<string, string> }
> = {
  sales_items: { label: "SKU kinh doanh", actions: ["view", "import"] },
  customers: { label: "khách hàng ERP", actions: ["view", "import"] },
  pricing: { label: "giá bán ERP", actions: ["view", "update"] },
  sales: {
    label: "phiếu bán ERP",
    actions: ["view", "confirm", "edit", "hide", "unhide", "void", "history"],
  },
  stock: { label: "kho ERP", actions: ["view", "confirm", "void", "adjust", "override"] },
  reports: { label: "báo cáo ERP", actions: ["view"] },
  imports: { label: "dữ liệu ERP", actions: ["preview", "map", "commit", "reconcile"] },
  catalogue_erp: { label: "liên kết catalogue ERP", actions: ["read"] },
  customer_access: {
    label: "khách truy cập",
    actions: ["view", "delete", "manage_exclusions"],
  },
  account: {
    label: "tài khoản",
    actions: [
      "view",
      "create",
      "update",
      "delete",
      "activate",
      "deactivate",
      "unlock",
      "assign_role",
      "revoke_session",
    ],
  },
  role: {
    label: "vai trò",
    actions: ["view", "create", "update", "delete", "assign_permission"],
  },
  permission: { label: "danh sách quyền", actions: ["view"] },
  audit: { label: "nhật ký hệ thống", actions: ["view"] },
  dashboard: { label: "bảng điều khiển", actions: ["view"] },
  product: {
    label: "sản phẩm",
    actions: ["view", "create", "update", "delete", "export"],
  },
  customer: {
    label: "khách mua hàng",
    actions: ["view", "create", "update", "delete", "export"],
  },
  sales_slip: {
    label: "kinh doanh",
    actions: ["view", "create", "update", "delete", "export"],
  },
  post: {
    label: "nội dung",
    actions: ["view", "create", "update", "delete", "export"],
  },
  homepage: { label: "trang chủ", actions: ["view", "create", "update", "delete"] },
  hero: {
    label: "Hero Slider",
    actions: ["view", "create", "update", "design", "publish", "delete"],
    actionLabels: { update: "Sửa nội dung" },
  },
  notification: { label: "thông báo", actions: ["view", "update"] },
  settings: { label: "cài đặt", actions: ["view", "update", "settings"] },
  components: { label: "thành phần giao diện", actions: ["view"] },
};
const actions: Record<string, string> = {
  confirm: "Xác nhận",
  edit: "Chỉnh sửa",
  hide: "Ẩn",
  unhide: "Hiện lại",
  void: "Hủy",
  history: "Xem lịch sử",
  adjust: "Điều chỉnh",
  override: "Cho phép vượt tồn",
  import: "Nhập",
  preview: "Xem trước",
  map: "Ánh xạ",
  commit: "Công bố",
  reconcile: "Đối soát",
  read: "Đọc",
  manage_exclusions: "Quản lý loại trừ IP",
  view: "Xem",
  create: "Tạo",
  update: "Chỉnh sửa",
  design: "Thiết kế",
  publish: "Xuất bản",
  delete: "Xóa",
  export: "Xuất dữ liệu",
  activate: "Kích hoạt",
  deactivate: "Ngừng hoạt động",
  unlock: "Mở khóa đăng nhập",
  assign_role: "Cấp vai trò cho",
  assign_permission: "Cấp quyền cho",
  revoke_session: "Thu hồi phiên của",
  settings: "Quản lý",
};
export const permissionDefinitions = Object.entries(resources).flatMap(([resource, config]) =>
  config.actions.map((action) => ({
    code: `${resource}.${action}`,
    description: `${config.actionLabels?.[action] ?? actions[action]} ${config.label}`,
  })),
);
