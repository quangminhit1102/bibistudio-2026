import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { mediaHeader } from "../dist/content/media-header.js";
import { avatarHeader } from "../dist/profile/avatar-header.js";
import { pngImage, jpegImage } from "./helpers/avatar-images.mjs";

function chunk(name, data) {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([
    Buffer.from(name),
    size,
    data,
    ...(data.length % 2 ? [Buffer.alloc(1)] : []),
  ]);
}
function riff(chunks) {
  const data = Buffer.concat([Buffer.from("WEBP"), ...chunks]),
    size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from("RIFF"), size, data]);
}
test("media header supports static VP8, VP8L and VP8X without changing JPEG/PNG or avatar policy", async () => {
  for (const options of [
    { lossless: true },
    { lossless: false },
    { lossless: false, alpha: true },
  ]) {
    const bytes = await sharp({
      create: {
        width: 40,
        height: 60,
        channels: options.alpha ? 4 : 3,
        background: { r: 12, g: 24, b: 36, alpha: options.alpha ? 0.5 : 1 },
      },
    })
      .webp(options)
      .toBuffer();
    assert.deepEqual(mediaHeader(bytes, "image/webp"), { width: 40, height: 60 });
    assert.throws(() => avatarHeader(bytes, "image/webp"));
    assert.throws(() => mediaHeader(bytes, "image/png"));
  }
  for (const [mime, bytes] of [
    ["image/png", pngImage()],
    ["image/jpeg", jpegImage()],
  ])
    assert.deepEqual(mediaHeader(bytes, mime), { width: 40, height: 60 });
});
test("WebP rejects invalid sizes, chunks, signatures, animation, dimensions and inconsistent canvases", async () => {
  const valid = await sharp({ create: { width: 40, height: 60, channels: 3, background: "red" } })
    .webp()
    .toBuffer();
  for (let n = 0; n < valid.length; n++)
    assert.throws(() => mediaHeader(valid.subarray(0, n), "image/webp"));
  const wrongSize = Buffer.from(valid);
  wrongSize.writeUInt32LE(valid.length, 4);
  const badFrame = Buffer.from(valid);
  badFrame[23] ^= 1;
  const frame = valid.subarray(20, 20 + valid.readUInt32LE(16));
  const huge = Buffer.from(frame);
  huge.writeUInt16LE(16383, 6);
  huge.writeUInt16LE(16383, 8);
  const zero = Buffer.from(frame);
  zero.writeUInt16LE(0, 6);
  const extended = Buffer.alloc(10);
  extended.writeUIntLE(99, 4, 3);
  extended.writeUIntLE(99, 7, 3);
  const animated = Buffer.from(extended);
  animated[0] = 2;
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from("<svg/>"),
    wrongSize,
    badFrame,
    Buffer.concat([valid, Buffer.alloc(1)]),
    riff([chunk("VP8 ", huge)]),
    riff([chunk("VP8 ", zero)]),
    riff([chunk("VP8X", animated), chunk("VP8 ", frame)]),
    riff([chunk("ANIM", Buffer.alloc(6)), chunk("VP8 ", frame)]),
    riff([chunk("ANMF", Buffer.alloc(16)), chunk("VP8 ", frame)]),
    riff([chunk("VP8X", extended), chunk("VP8 ", frame)]),
    riff([chunk("VP8 ", frame), chunk("VP8 ", frame)]),
    riff([chunk("VP8X", Buffer.alloc(10))]),
  ])
    assert.throws(() => mediaHeader(bytes, "image/webp"));
  assert.throws(() => mediaHeader(Buffer.alloc(2097153), "image/webp"), { status: 413 });
  const lossless = Buffer.from([0x2f, 0xff, 0xff, 0xff, 0xff, 1]);
  assert.throws(() => mediaHeader(riff([chunk("VP8L", lossless)]), "image/webp"));
  const malformed = riff([chunk("JUNK", Buffer.from([1])), chunk("VP8 ", frame)]);
  malformed[21] = 1;
  assert.throws(() => mediaHeader(malformed, "image/webp"));
});
