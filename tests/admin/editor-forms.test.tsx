import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PostForm from "../../src/features/admin/content/components/post-form";
import ProductForm from "../../src/features/admin/products/components/product-form";
import { postConfig } from "../../src/features/admin/content/config";
import { categoryConfig, productConfig } from "../../src/features/admin/products/config";
import { RecordForm } from "../../src/features/admin/shared/forms/record-form";
import { schemas } from "../../src/features/admin/services/validation";
import { writeRichContent } from "../../src/features/admin/content/rich-content";
import DOMPurify from "dompurify";
const editorState = vi.hoisted(() => ({ englishReady: true }));
beforeEach(() => {
  editorState.englishReady = true;
});
it("displays a read-only author label rather than its identifier", () => {
  mount(
    <PostForm
      initial={{
        ...postConfig.defaults,
        authorId: "private-user-id",
        authorLabel: "Người viết bài",
      }}
      onSave={vi.fn()}
      onCancel={() => {}}
    />,
  );
  expect(screen.getByLabelText("Tác giả")).toHaveValue("Người viết bài");
  expect(screen.getByLabelText("Tác giả")).toHaveAttribute("readonly");
  expect(screen.queryByDisplayValue("private-user-id")).not.toBeInTheDocument();
});
it("uses the current author label in preview when the demo account loads after the draft", async () => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const form = (authorLabel: string) => (
    <QueryClientProvider client={query}>
      <PostForm
        initial={{ ...postConfig.defaults, authorLabel }}
        onSave={vi.fn()}
        onCancel={() => {}}
      />
    </QueryClientProvider>
  );
  const view = render(form("—"));
  view.rerender(form("Người viết hiện tại"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Xem trước", exact: true }));
  expect(
    await screen.findByText(/^Người viết hiện tại(?: ·|$)/, { selector: ".a-preview-meta" }),
  ).toBeInTheDocument();
  query.clear();
});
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
        onReadyChange?.(label?.includes("tiếng Anh") ? editorState.englishReady : true);
      }, [onReadyChange]);
      return (
        <>
          <textarea
            aria-label={label ?? "Nội dung bài viết"}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          {label?.includes("tiếng Anh") && (
            <button type="button" onClick={() => onReadyChange?.(false)}>
              Tải lại trình biên tập tiếng Anh
            </button>
          )}
        </>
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
it("keeps the original VI field order around the language tab", async () => {
  mount(
    <PostForm
      initial={{ ...postConfig.defaults, id: "p", title: "VI", slug: "vi" }}
      onSave={vi.fn()}
      onCancel={() => {}}
    />,
  );
  const title = screen.getByLabelText(/^Tiêu đề\s*\*?$/);
  const slug = screen.getByLabelText(/^Đường dẫn/);
  const excerpt = screen.getByLabelText(/^Tóm tắt$/);
  const status = screen.getByLabelText(/^Trạng thái/);
  const cover = screen.getByRole("heading", { name: "Ảnh bìa" });
  const body = await screen.findByLabelText("Nội dung bài viết");
  const seo = screen.getByText("Thiết lập SEO", { exact: true });
  for (const [first, second] of [
    [title, slug],
    [slug, excerpt],
    [excerpt, status],
    [status, cover],
    [cover, body],
    [body, seo],
  ]) {
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  }
});
it("does not sanitize the EN body again on unrelated text keystrokes", async () => {
  const marker = "Memoized English body";
  const spy = vi.spyOn(DOMPurify, "sanitize");
  try {
    const user = mount(
      <PostForm
        initial={{
          ...postConfig.defaults,
          id: "p",
          title: "VI",
          slug: "vi",
          contentEn: writeRichContent(`<p>${marker}</p>`),
        }}
        onSave={vi.fn()}
        onCancel={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Lưu thay đổi" })).toBeEnabled());
    const calls = () =>
      spy.mock.calls.filter(([html]) => typeof html === "string" && html.includes(marker)).length;
    const initialCalls = calls();
    expect(initialCalls).toBeGreaterThan(0);
    await user.type(screen.getByLabelText(/^Tiêu đề\s*\*?$/), " changed");
    expect(calls()).toBe(initialCalls);
    await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
    fireEvent.change(screen.getByLabelText("Nội dung bài viết tiếng Anh"), {
      target: { value: writeRichContent(`<p>${marker} edited</p>`) },
    });
    expect(calls()).toBeGreaterThan(initialCalls);
  } finally {
    spy.mockRestore();
  }
});
it("edits all post English fields without changing Vietnamese or slug, and tab navigation is not dirty", async () => {
  const initial = {
    ...postConfig.defaults,
    id: "p",
    title: "Tiêu đề VI",
    slug: "giu-slug",
    content: writeRichContent("<p>Nội dung VI</p>"),
  };
  const save = vi.fn(),
    dirty = vi.fn();
  const user = mount(
    <PostForm initial={initial} onSave={save} onCancel={() => {}} onDirtyChange={dirty} />,
  );
  const englishTab = screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" });
  await user.click(englishTab);
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Tiếng Anh (tùy chọn)");
  await user.type(screen.getByLabelText(/^Tiêu đề \(tiếng Anh\)/), "English title");
  await user.type(screen.getByLabelText(/^Tóm tắt \(tiếng Anh\)/), "English summary");
  const contentEn = writeRichContent("<p>English story.</p>");
  fireEvent.change(screen.getByLabelText("Nội dung bài viết tiếng Anh"), {
    target: { value: contentEn },
  });
  await user.click(screen.getByText("Thiết lập SEO tiếng Anh"));
  await user.type(screen.getByLabelText(/^Tiêu đề SEO \(tiếng Anh\)/), "English SEO");
  await user.type(screen.getByLabelText(/^Mô tả SEO \(tiếng Anh\)/), "English description");
  await user.keyboard("{Control>}{Home}{/Control}");
  await user.click(screen.getByRole("tab", { name: "Tiếng Việt" }));
  expect(screen.getByLabelText(/^Tiêu đề\s*\*?$/)).toHaveValue(initial.title);
  expect(screen.getByLabelText("Nội dung bài viết")).toHaveValue(initial.content);
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ...initial,
        titleEn: "English title",
        excerptEn: "English summary",
        contentEn,
        seoTitleEn: "English SEO",
        seoDescriptionEn: "English description",
      }),
    ),
  );
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));
  await user.click(englishTab);
  expect(screen.getByLabelText(/^Tiêu đề \(tiếng Anh\)/)).toHaveValue("English title");
});
it("keeps optional loading English out of the VI save gate", async () => {
  editorState.englishReady = false;
  const save = vi.fn();
  const user = mount(
    <PostForm
      initial={{ ...postConfig.defaults, id: "p", title: "VI", slug: "vi" }}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
  await user.click(screen.getByRole("tab", { name: "Tiếng Việt" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu thay đổi" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ titleEn: "", contentEn: "" })),
  );
});
it("blocks a reloading edited English editor even when the Vietnamese tab is selected", async () => {
  const save = vi.fn();
  const user = mount(
    <PostForm
      initial={{ ...postConfig.defaults, id: "p", title: "VI", slug: "vi" }}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
  fireEvent.change(screen.getByLabelText("Nội dung bài viết tiếng Anh"), {
    target: { value: writeRichContent("<p>Edited</p>") },
  });
  await user.click(screen.getByRole("button", { name: "Tải lại trình biên tập tiếng Anh" }));
  await user.click(screen.getByRole("tab", { name: "Tiếng Việt" }));
  expect(screen.getByRole("button", { name: "Lưu thay đổi" })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});
it("requires Vietnamese and retains both languages after server errors, with locale-aware preview and keyboard tabs", async () => {
  const save = vi.fn().mockRejectedValue(new Error("Dữ liệu đã thay đổi."));
  const user = mount(
    <PostForm
      initial={{
        ...postConfig.defaults,
        id: "p",
        slug: "vi",
        title: "",
        content: writeRichContent("<p>Nội dung VI</p>"),
      }}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  const viTab = screen.getByRole("tab", { name: "Tiếng Việt" });
  viTab.focus();
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" })).toHaveFocus();
  await user.type(screen.getByLabelText(/^Tiêu đề \(tiếng Anh\)/), "English");
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  expect(save).not.toHaveBeenCalled();
  await waitFor(() => expect(viTab).toHaveAttribute("aria-selected", "true"));
  await user.type(screen.getByLabelText(/^Tiêu đề\s*\*/), "VI");
  await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
  await user.click(screen.getByRole("button", { name: "Xem trước" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Đang xem bản tiếng Việt");
  expect(screen.getByRole("heading", { name: "VI", exact: true })).toBeVisible();
  await user.keyboard("{Escape}");
  const contentEn = writeRichContent("<p>A story.</p>");
  fireEvent.change(screen.getByLabelText("Nội dung bài viết tiếng Anh"), {
    target: { value: contentEn },
  });
  await user.click(screen.getByRole("button", { name: "Xem trước" }));
  expect(screen.getByRole("heading", { name: "English", exact: true })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Tiếng Việt", exact: true }));
  expect(screen.getByRole("heading", { name: "VI", exact: true })).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Dữ liệu đã thay đổi.");
  expect(screen.getByLabelText(/^Tiêu đề \(tiếng Anh\)/)).toHaveValue("English");
  expect(screen.getByLabelText("Nội dung bài viết tiếng Anh")).toHaveValue(contentEn);
  await user.click(viTab);
  expect(screen.getByLabelText(/^Tiêu đề\s*\*?$/)).toHaveValue("VI");
});
it("adds an optional Vietnamese-labelled English name only to content categories", async () => {
  const config = categoryConfig("content", "Chuyên mục"),
    save = vi.fn();
  const user = mount(
    <RecordForm
      initial={{ ...config.defaults, name: "VI", slug: "vi" }}
      fields={config.fields}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  await user.type(screen.getByLabelText(/^Tên tiếng Anh/), "Inspiration");
  await user.click(screen.getByRole("button", { name: /Lưu/ }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ name: "VI", nameEn: "Inspiration" }),
    ),
  );
  expect(categoryConfig("genre", "Thể loại").fields.some((f) => f.key === "nameEn")).toBe(false);
  expect(
    schemas.categories.safeParse({
      ...config.defaults,
      name: "VI",
      slug: "vi",
      nameEn: "x".repeat(192),
    }).success,
  ).toBe(false);
});
it.each(["", "A partial translation"])(
  "saves optional empty/partial English (%s) without requiring its body",
  async (titleEn) => {
    const save = vi.fn();
    const user = mount(
      <PostForm
        initial={{ ...postConfig.defaults, id: "p", title: "VI", slug: "vi" }}
        onSave={save}
        onCancel={() => {}}
      />,
    );
    await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
    if (titleEn) await user.type(screen.getByLabelText(/^Tiêu đề \(tiếng Anh\)/), titleEn);
    await user.click(screen.getByRole("button", { name: "Lưu thay đổi", exact: true }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ title: "VI", titleEn, contentEn: "" }),
      ),
    );
  },
);
it("preserves untouched raw bodies when an English editor initializes with harmless empty serialization", async () => {
  const save = vi.fn();
  const content = JSON.stringify({ format: "html-v1", html: "<p><b>VI</b></p>" });
  const user = mount(
    <PostForm
      initial={{ ...postConfig.defaults, id: "p", title: "VI", slug: "vi", content }}
      onSave={save}
      onCancel={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("Nội dung bài viết"), {
    target: { value: writeRichContent("<p><strong>VI</strong></p>") },
  });
  await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
  fireEvent.change(screen.getByLabelText("Nội dung bài viết tiếng Anh"), {
    target: { value: writeRichContent("<p><br></p>") },
  });
  await user.click(screen.getByRole("button", { name: "Lưu thay đổi", exact: true }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ content, contentEn: "" })),
  );
});
it("keeps both post languages inspectable but read-only while writes are blocked", async () => {
  const save = vi.fn();
  const user = mount(
    <PostForm
      initial={{ ...postConfig.defaults, id: "p", title: "VI", slug: "vi", titleEn: "English" }}
      writeBlocked
      onSave={save}
      onCancel={() => {}}
    />,
  );
  await user.click(screen.getByRole("tab", { name: "Tiếng Anh (tùy chọn)" }));
  const title = screen.getByLabelText(/^Tiêu đề \(tiếng Anh\)/);
  expect(title).toBeDisabled();
  expect(title).toHaveValue("English");
  expect(screen.getByRole("button", { name: "Lưu thay đổi", exact: true })).toBeDisabled();
  await user.click(screen.getByRole("tab", { name: "Tiếng Việt", exact: true }));
  expect(screen.getByLabelText(/^Tiêu đề\s*\*?$/)).toHaveValue("VI");
  expect(save).not.toHaveBeenCalled();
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
  expect(screen.getByRole("textbox", { name: /^Tiêu đề SEO/ })).toBeVisible();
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
