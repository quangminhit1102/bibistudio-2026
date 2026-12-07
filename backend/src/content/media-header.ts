import { ApiError } from "../http/errors";
import { avatarHeader } from "../profile/avatar-header";

const invalid = () => new ApiError(422, "INVALID_MEDIA", "Ảnh không hợp lệ hoặc đã bị hỏng");
const unsupported = () => new ApiError(415, "MEDIA_FORMAT", "Dùng ảnh JPEG, PNG hoặc WebP tĩnh");
const metadata = () =>
  new ApiError(
    422,
    "MEDIA_METADATA",
    "Ảnh chứa siêu dữ liệu EXIF/XMP. Vui lòng xuất lại ảnh không kèm siêu dữ liệu.",
  );
function dimensions(width: number, height: number) {
  if (!width || !height) throw invalid();
  if (width * height > 16000000)
    throw new ApiError(413, "MEDIA_TOO_LARGE", "Ảnh tối đa16triệu pixel");
  return { width, height };
}
export function mediaHeader(bytes: Buffer, mime: string): { width: number; height: number } {
  if (mime !== "image/webp") {
    const { width, height } = avatarHeader(bytes, mime);
    return { width, height };
  }
  if (bytes.length > 2097152) throw new ApiError(413, "MEDIA_TOO_LARGE", "Ảnh tối đa2MiB");
  if (
    bytes.length < 12 ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.toString("latin1", 8, 12) !== "WEBP"
  )
    throw unsupported();
  if (bytes.readUInt32LE(4) !== bytes.length - 8) throw invalid();
  let cursor = 12,
    count = 0,
    flags: number | undefined,
    canvas: { width: number; height: number } | undefined,
    image: { width: number; height: number } | undefined,
    alpha = false,
    lossless = false,
    encodedAlpha = false;
  const seen = new Set<string>();
  while (cursor < bytes.length) {
    if (++count > 4096 || cursor + 8 > bytes.length) throw invalid();
    const name = bytes.toString("latin1", cursor, cursor + 4),
      size = bytes.readUInt32LE(cursor + 4),
      start = cursor + 8,
      end = start + size,
      padded = end + (size % 2);
    if (!/^[A-Za-z0-9 ]{4}$/.test(name) || padded > bytes.length || (size % 2 && bytes[end] !== 0))
      throw invalid();
    const data = bytes.subarray(start, end);
    if (name === "ANIM" || name === "ANMF") throw unsupported();
    if (name === "EXIF" || name === "XMP ") throw metadata();
    if (!["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP"].includes(name) || seen.has(name)) throw invalid();
    if (name === "VP8X") {
      if (cursor !== 12 || size !== 10) throw invalid();
      flags = data[0];
      if (flags & 2) throw unsupported();
      if (flags & 12) throw metadata();
      if (flags & 0xc1 || data[1] || data[2] || data[3]) throw invalid();
      canvas = dimensions(data.readUIntLE(4, 3) + 1, data.readUIntLE(7, 3) + 1);
    } else if (name === "VP8 ") {
      if (
        image ||
        size < 11 ||
        data[0] & 1 ||
        ((data[0] >> 1) & 7) > 3 ||
        !(data[0] & 16) ||
        !data.subarray(3, 6).equals(Buffer.from([0x9d, 1, 0x2a]))
      )
        throw invalid();
      const partition = data.readUIntLE(0, 3) >>> 5;
      if (!partition || partition > size - 10) throw invalid();
      image = dimensions(data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff);
    } else if (name === "VP8L") {
      if (image || alpha || size < 6 || data[0] !== 0x2f || data[4] & 0xe0) throw invalid();
      const bits = data.readUInt32LE(1);
      lossless = true;
      encodedAlpha = Boolean(bits & 0x10000000);
      image = dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    } else if (name === "ALPH") {
      if (
        flags === undefined ||
        image ||
        size < 2 ||
        data[0] & 0xc0 ||
        (data[0] & 3) > 1 ||
        ((data[0] >> 4) & 3) > 1
      )
        throw invalid();
      alpha = true;
    } else if (
      name === "ICCP" &&
      (flags === undefined ||
        image ||
        alpha ||
        size < 128 ||
        data.readUInt32BE(0) !== size ||
        data.toString("latin1", 36, 40) !== "acsp")
    )
      throw invalid();
    seen.add(name);
    cursor = padded;
  }
  if (!image || (alpha && lossless)) throw invalid();
  if (canvas && (canvas.width !== image.width || canvas.height !== image.height)) throw invalid();
  if (flags !== undefined) {
    if (Boolean(flags & 16) !== (alpha || encodedAlpha) || Boolean(flags & 32) !== seen.has("ICCP"))
      throw invalid();
  }
  return image;
}
