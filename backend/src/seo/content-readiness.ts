import { meaningfulHtml, visibleText } from "./rich-content-readiness";
export {
  productLocaleReady,
  typeLocaleReady,
  collectionLocaleReady,
  staticLocaleReady,
  blogLocaleReady,
} from "./locale-readiness";

export function postLocaleReady(
  value: { title_en?: unknown; content_en?: unknown },
  locale: string,
): boolean {
  if (locale === "vi") return true;
  if (locale !== "en" || !visibleText(value.title_en) || typeof value.content_en !== "string")
    return false;
  let body: unknown;
  try {
    body = JSON.parse(value.content_en);
  } catch {
    return false;
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    !("format" in body) ||
    body.format !== "html-v1" ||
    !("html" in body) ||
    typeof body.html !== "string"
  )
    return false;
  return meaningfulHtml(body.html);
}
