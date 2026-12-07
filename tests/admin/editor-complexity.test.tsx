import { expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import DOMPurify from "dompurify";
import RichEditor from "../../src/features/admin/content/components/rich-editor";
import { readRichContent, writeRichContent } from "../../src/features/admin/content/rich-content";
import { renderArticle } from "../../src/lib/content-html";
import { schemas } from "../../src/features/admin/services/validation";
import { postConfig } from "../../src/features/admin/content/config";

vi.mock("../../src/features/admin/services/context", () => {
  const runtime = { store: { get: async () => undefined } };
  return { useAdmin: () => runtime };
});
vi.mock("../../src/features/admin/content/components/media-picker", () => ({
  default: () => null,
}));
vi.mock("@tinymce/tinymce-react", () => ({
  Editor: (props: {
    onInit: (event: unknown, editor: unknown) => void;
    onEditorChange: (content: string) => void;
    init: {
      paste_preprocess: (
        plugin: unknown,
        args: { content: string; preventDefault: () => void },
      ) => void;
    };
  }) => (
    <>
      <textarea
        aria-label="editor"
        onFocus={() => props.onInit({}, { initialized: true })}
        onChange={(e) => props.onEditorChange(e.target.value)}
      />
      <button
        type="button"
        onClick={() => {
          const args = { content: "<b>".repeat(41), preventDefault: vi.fn() };
          props.init.paste_preprocess({}, args);
          if (!args.preventDefault.mock.calls.length) props.onEditorChange(args.content);
        }}
      >
        Dán quá giới hạn
      </button>
    </>
  ),
}));
const html = "<b>".repeat(41) + "Nội dung đã lưu<script>alert(1)</script>";
const raw = JSON.stringify({ format: "html-v1", html });

it("cancels an excessive paste before it can replace selected stored content with an empty body", async () => {
  const changed = vi.fn();
  render(
    <RichEditor
      value={JSON.stringify({ format: "html-v1", html: "<p>Giữ nguyên bài</p>" })}
      onChange={changed}
    />,
  );
  fireEvent.focus(await screen.findByLabelText("editor"));
  fireEvent.click(screen.getByRole("button", { name: "Dán quá giới hạn" }));
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Nội dung quá phức tạp");
});

it("loading an excessive stored body offers ready source repair without parsing or changing stored bytes", async () => {
  const changed = vi.fn();
  const ready = vi.fn();
  const parser = vi.spyOn(DOMPurify, "sanitize");
  render(<RichEditor value={raw} onChange={changed} onReadyChange={ready} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Nội dung quá phức tạp");
  expect(screen.queryByLabelText("editor")).toBeNull();
  expect(changed).not.toHaveBeenCalled();
  expect(parser).not.toHaveBeenCalled();
  const source = screen.getByRole("textbox", { name: "Nội dung bài viết (mã HTML)" });
  expect(source).toHaveValue(html);
  expect(ready).toHaveBeenLastCalledWith(true);
  fireEvent.change(source, { target: { value: "<p>Sửa lại<script>bad()</script></p>" } });
  expect(changed).toHaveBeenLastCalledWith(
    JSON.stringify({ format: "html-v1", html: "<p>Sửa lại<script>bad()</script></p>" }),
  );
  expect(parser).not.toHaveBeenCalled();
  fireEvent.change(source, { target: { value: "" } });
  expect(changed).toHaveBeenLastCalledWith(JSON.stringify({ format: "html-v1", html: "" }));
  parser.mockRestore();
});

it("keeps the source repair control disabled while writes are blocked", async () => {
  render(<RichEditor value={raw} onChange={vi.fn()} disabled />);
  expect(
    await screen.findByRole("textbox", { name: "Nội dung bài viết (mã HTML)" }),
  ).toBeDisabled();
});

it("typing an over-limit draft preserves it for validation, and reducing it allows editing again", async () => {
  const changed = vi.fn();
  render(<RichEditor value="" onChange={changed} />);
  const editor = await screen.findByLabelText("editor");
  fireEvent.focus(editor);
  fireEvent.change(editor, { target: { value: html } });
  expect(changed).toHaveBeenLastCalledWith(raw);
  expect(screen.getByRole("alert")).toHaveTextContent("Nội dung quá phức tạp");
  fireEvent.change(editor, { target: { value: "<p>Sửa lại</p>" } });
  expect(changed).toHaveBeenLastCalledWith(
    JSON.stringify({ format: "html-v1", html: "<p>Sửa lại</p>" }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["content", "contentEn"])(
  "rejects %s before any sanitization can replace a body with empty HTML",
  (field) => {
    const result = schemas.posts.safeParse({
      ...postConfig.defaults,
      title: "Title",
      slug: "title",
      authorId: "user-1",
      [field]: raw,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: [field],
            message: expect.stringContaining("Nội dung quá phức tạp"),
          }),
        ]),
      );
    expect(() => writeRichContent(html)).toThrow(/Nội dung quá phức tạp/);
  },
);

it("renders oversized stored HTML as inert text without parsing it or dropping its source", () => {
  const parser = vi.spyOn(DOMPurify, "sanitize");
  const result = renderArticle(raw);
  expect(result.html).toContain("Nội dung đã lưu");
  expect(result.html).toContain("&lt;script&gt;");
  expect(result.html).not.toContain("<script>");
  expect(readRichContent(raw)).toBe(result.html);
  expect(result.toc).toEqual([]);
  expect(parser).not.toHaveBeenCalled();
  parser.mockRestore();
});
