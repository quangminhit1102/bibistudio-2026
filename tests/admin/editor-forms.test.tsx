import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PostForm from "../../src/features/admin/content/components/post-form";
import ProductForm from "../../src/features/admin/products/components/product-form";
import { postConfig } from "../../src/features/admin/content/config";
import { productConfig } from "../../src/features/admin/products/config";
import { schemas } from "../../src/features/admin/services/validation";
vi.mock("../../src/features/admin/services/context", () => {
  const rows = [
    { id: "user-1", name: "BiBi", kind: "content" },
    { id: "cat-journal", name: "Nhật ký", kind: "content" },
    { id: "cat-notebook", name: "Sổ tay", kind: "product" },
  ];
  const runtime = {
    ensure: async () => {},
    store: {
      list: async () => rows,
      get: async () => undefined,
    },
    service: () => ({
      list: async () => ({ items: rows, total: rows.length, page: 1, pageSize: 500 }),
    }),
  };
  return { useAdmin: () => runtime };
});
vi.mock("../../src/features/admin/content/components/rich-editor", async () => {
  const React = await import("react");
  return {
    default: function MockRichEditor({
      value,
      onChange,
      onReadyChange,
      label,
    }: {
      value: string;
      onChange: (value: string) => void;
      onReadyChange?: (ready: boolean) => void;
      label?: string;
    }) {
      React.useEffect(() => {
        onReadyChange?.(true);
      }, [onReadyChange]);
      return (
        <textarea
          aria-label={label ?? "Nội dung bài viết"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    },
  };
});
vi.mock("../../src/features/admin/content/components/media-picker", () => ({
  default: () => null,
}));
function mount(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return userEvent.setup();
}
const productInitial = () => ({
  ...productConfig.defaults,
  name: "Sổ",
  productCode: "0001",
  slug: "so",
  productType: "notebook",
  collection: "explore-vietnam",
  seoTitle: "SEO VI",
  seoDescription: "Mô tả VI",
});
it.each([false, true])(
  "renders and saves English SEO on the real product form (edit=%s)",
  async (edit) => {
    const initial = { ...productInitial(), ...(edit ? { id: "p", revision: 7 } : {}) };
    const save = vi.fn();
    const dirty = vi.fn();
    const user = mount(
      <ProductForm initial={initial} onSave={save} onCancel={() => {}} onDirtyChange={dirty} />,
    );
    await user.click(screen.getByText("Thiết lập SEO"));
    const title = screen.getByLabelText(/^Tiêu đề SEO \(English\)/);
    const description = screen.getByLabelText(/^Mô tả SEO \(English\)/);
    expect(title).toBeVisible();
    expect(title).toHaveValue("");
    expect(description).toBeVisible();
    expect(description).toHaveValue("");
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
    await user.type(title, "EN title");
    await user.type(description, "EN description");
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true));
    const submit = screen.getByRole("button", {
      name: edit ? "Lưu thay đổi" : "Tạo sản phẩm",
      exact: true,
    });
    await user.click(submit);
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          seoTitleEn: "EN title",
          seoDescriptionEn: "EN description",
          seoTitle: "SEO VI",
          seoDescription: "Mô tả VI",
        }),
      ),
    );
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
    await user.clear(title);
    await user.click(submit);
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ seoTitleEn: "", seoDescriptionEn: "EN description" }),
      ),
    );
  },
);
it("validates both SEO lengths on save and retains the rejected draft with field errors", async () => {
  const save = vi.fn(async (values: Record<string, unknown>) => {
    const result = schemas.products
      .pick({ seoTitleEn: true, seoDescriptionEn: true })
      .safeParse(values);
    if (!result.success)
      throw {
        details: result.error.issues.map((issue) => ({
          field: issue.path[0],
          message: issue.message,
        })),
      };
  });
  const user = mount(
    <ProductForm initial={{ ...productInitial(), id: "p" }} onSave={save} onCancel={() => {}} />,
  );
  await user.click(screen.getByText("Thiết lập SEO"));
  const title = screen.getByLabelText(/^Tiêu đề SEO \(English\)/);
  const description = screen.getByLabelText(/^Mô tả SEO \(English\)/);
  fireEvent.change(title, { target: { value: "T".repeat(101) } });
  fireEvent.change(description, { target: { value: "D".repeat(321) } });
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await waitFor(() =>
    expect(screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("100"))).toBe(
      true,
    ),
  );
  expect(screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("320"))).toBe(
    true,
  );
  expect(title).toHaveValue("T".repeat(101));
  expect(description).toHaveValue("D".repeat(321));
  fireEvent.change(title, { target: { value: "T".repeat(100) } });
  fireEvent.change(description, { target: { value: "D".repeat(320) } });
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await waitFor(() => expect(screen.queryAllByRole("alert")).toHaveLength(0));
});
it("keeps both English SEO drafts after an API failure and can retry", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("API không sẵn sàng"))
    .mockResolvedValue(undefined);
  const dirty = vi.fn();
  const user = mount(
    <ProductForm
      initial={{ ...productInitial(), id: "p" }}
      onSave={save}
      onCancel={() => {}}
      onDirtyChange={dirty}
    />,
  );
  await user.click(screen.getByText("Thiết lập SEO"));
  await user.type(screen.getByLabelText(/^Tiêu đề SEO \(English\)/), "Keep EN title");
  await user.type(screen.getByLabelText(/^Mô tả SEO \(English\)/), "Keep EN description");
  const submit = screen.getByRole("button", { name: "Lưu thay đổi" });
  await user.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("API không sẵn sàng");
  expect(screen.getByLabelText(/^Tiêu đề SEO \(English\)/)).toHaveValue("Keep EN title");
  expect(screen.getByLabelText(/^Mô tả SEO \(English\)/)).toHaveValue("Keep EN description");
  expect(dirty).toHaveBeenLastCalledWith(true);
  await user.click(submit);
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("defaults missing legacy EN SEO fields without making the product form dirty", async () => {
  const initial = { ...productInitial(), id: "legacy-product" };
  delete initial.seoTitleEn;
  delete initial.seoDescriptionEn;
  const dirty = vi.fn();
  const user = mount(
    <ProductForm initial={initial} onSave={() => {}} onCancel={() => {}} onDirtyChange={dirty} />,
  );
  await user.click(screen.getByText("Thiết lập SEO"));
  expect(screen.getByLabelText(/^Tiêu đề SEO \(English\)/)).toHaveValue("");
  expect(screen.getByLabelText(/^Mô tả SEO \(English\)/)).toHaveValue("");
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
});
it("disables the new fields and saving when product writes are blocked", async () => {
  const save = vi.fn();
  const user = mount(
    <ProductForm
      initial={{ ...productInitial(), id: "p", seoTitleEn: "Keep draft" }}
      onSave={save}
      onCancel={() => {}}
      writeBlocked
    />,
  );
  await user.click(screen.getByText("Thiết lập SEO"));
  expect(screen.getByLabelText(/^Tiêu đề SEO \(English\)/)).toBeDisabled();
  expect(screen.getByLabelText(/^Mô tả SEO \(English\)/)).toBeDisabled();
  expect(screen.getByLabelText(/^Tiêu đề SEO \(English\)/)).toHaveValue("Keep draft");
  expect(screen.getByRole("button", { name: "Lưu thay đổi" })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});
it("does not show product English SEO inputs in the blog editor", async () => {
  const user = mount(
    <PostForm initial={{ ...postConfig.defaults }} onSave={() => {}} onCancel={() => {}} />,
  );
  await user.click(screen.getByText("Thiết lập SEO"));
  expect(screen.queryByLabelText(/^Tiêu đề SEO \(English\)/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/^Mô tả SEO \(English\)/)).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Tiêu đề SEO/)).toBeVisible();
});
it("accepts multiple product tags typed with commas without merging them", async () => {
  const save = vi.fn();
  const user = mount(
    <ProductForm
      initial={{
        ...productConfig.defaults,
        id: "p",
        name: "Sổ",
        productCode: "0001",
        slug: "so",
        productType: "notebook",
        collection: "explore-vietnam",
      }}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  await user.type(screen.getByRole("textbox", { name: "Thẻ", exact: true }), "Bản đồ, Đà Lạt");
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ tags: ["Bản đồ", "Đà Lạt"] })),
  );
});
it("generates a new article slug until manually edited, then saves draft with current values", async () => {
  const save = vi.fn();
  const user = mount(
    <PostForm initial={{ ...postConfig.defaults }} onSave={save} onCancel={() => {}} />,
  );
  await user.type(screen.getByLabelText(/^Tiêu đề\s*\*?$/), "Sổ tay Đà Lạt");
  expect(screen.getByLabelText(/^Đường dẫn/)).toHaveValue("so-tay-da-lat");
  await user.clear(screen.getByLabelText(/^Đường dẫn/));
  await user.type(screen.getByLabelText(/^Đường dẫn/), "nhat-ky");
  await user.type(screen.getByLabelText(/^Tiêu đề\s*\*?$/), " mới");
  expect(screen.getByLabelText(/^Đường dẫn/)).toHaveValue("nhat-ky");
  await user.click(screen.getByRole("button", { name: "Lưu nháp" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Sổ tay Đà Lạt mới", slug: "nhat-ky", status: "draft" }),
    ),
  );
});
it("keeps edited values visible after a revision conflict and preserves existing slugs", async () => {
  const user = mount(
    <PostForm
      initial={{ ...postConfig.defaults, id: "p", title: "Cũ", slug: "giu-slug" }}
      onSave={async () => {
        throw new Error("Dữ liệu đã thay đổi.");
      }}
      onCancel={() => {}}
    />,
  );
  await user.type(screen.getByLabelText(/^Tiêu đề\s*\*?$/), " mới");
  expect(screen.getByLabelText(/^Đường dẫn/)).toHaveValue("giu-slug");
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Dữ liệu đã thay đổi.");
  expect(screen.getByLabelText(/^Tiêu đề\s*\*?$/)).toHaveValue("Cũ mới");
});
it("previews an unsaved product without invoking save and keeps internal amounts out of the preview", async () => {
  const save = vi.fn();
  const user = mount(
    <ProductForm
      initial={{
        ...productConfig.defaults,
        id: "product",
        name: "Sổ tay",
        productCode: "0001",
        slug: "so-tay",
        productType: "notebook",
        collection: "explore-vietnam",
        price: 123456,
        stock: 7,
        reserved: 2,
      }}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  await user.type(screen.getByLabelText(/^Tên sản phẩm\s*\*?$/), " mới");
  await user.click(screen.getByRole("button", { name: "Xem trước" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Sổ tay mới");
  expect(screen.getByRole("dialog")).not.toHaveTextContent("123.456");
  expect(save).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ price: 123456, stock: 7, reserved: 2 }),
    ),
  );
});
