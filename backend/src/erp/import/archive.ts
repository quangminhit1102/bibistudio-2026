import { Unzip, UnzipInflate } from "fflate";
import { crc32 } from "node:zlib";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { checkCancelled, fileLimit, IMPORT_LIMITS, invalidFile } from "./contracts";

type Entry = {
  name: string;
  flags: number;
  method: number;
  crc: number;
  size: number;
  inflated: number;
  offset: number;
  end: number;
};
const utf8 = new TextDecoder("utf-8", { fatal: true });

export function directory(bytes: Uint8Array, maxInflated: number): Entry[] {
  if (bytes.length > IMPORT_LIMITS.compressed) throw fileLimit();
  if (bytes.length < 22) throw invalidFile();
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let e = bytes.length - 22;
  for (; e >= Math.max(0, bytes.length - 65557); e--)
    if (d.getUint32(e, true) === 0x06054b50 && e + 22 + d.getUint16(e + 20, true) === bytes.length)
      break;
  if (e < 0 || d.getUint32(e, true) !== 0x06054b50) throw invalidFile();
  const count = d.getUint16(e + 10, true),
    size = d.getUint32(e + 12, true),
    start = d.getUint32(e + 16, true);
  if (count > IMPORT_LIMITS.entries) throw fileLimit();
  if (
    d.getUint16(e + 4, true) !== 0 ||
    d.getUint16(e + 6, true) !== 0 ||
    d.getUint16(e + 8, true) !== count ||
    start + size !== e
  )
    throw invalidFile();
  const entries: Entry[] = [],
    names = new Set<string>();
  let cursor = start,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > e || d.getUint32(cursor, true) !== 0x02014b50) throw invalidFile();
    const flags = d.getUint16(cursor + 8, true),
      method = d.getUint16(cursor + 10, true),
      length = d.getUint16(cursor + 28, true),
      extra = d.getUint16(cursor + 30, true),
      comment = d.getUint16(cursor + 32, true);
    if (
      cursor + 46 + length + extra + comment > e ||
      d.getUint16(cursor + 34, true) !== 0 ||
      flags & ~0x080e ||
      ![0, 8].includes(method)
    )
      throw invalidFile();
    const name = utf8.decode(bytes.subarray(cursor + 46, cursor + 46 + length)),
      segments = name.split("/");
    if (
      !name ||
      name.length > 1024 ||
      /[\\:]/.test(name) ||
      [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
      name.startsWith("/") ||
      segments.some((s, j) => s === "." || s === ".." || (s === "" && j < segments.length - 1)) ||
      names.has(name)
    )
      throw invalidFile();
    if (((d.getUint32(cursor + 38, true) >>> 16) & 0xf000) === 0xa000) throw invalidFile();
    names.add(name);
    const entry = {
      name,
      flags,
      method,
      crc: d.getUint32(cursor + 16, true),
      size: d.getUint32(cursor + 20, true),
      inflated: d.getUint32(cursor + 24, true),
      offset: d.getUint32(cursor + 42, true),
      end: 0,
    };
    total += entry.inflated;
    if (total > maxInflated) throw fileLimit();
    entries.push(entry);
    cursor += 46 + length + extra + comment;
  }
  if (cursor !== e) throw invalidFile();
  const sorted = [...entries].sort((a, b) => a.offset - b.offset);
  let next = 0;
  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i],
      at = entry.offset;
    if (
      at !== next ||
      at + 30 > start ||
      d.getUint32(at, true) !== 0x04034b50 ||
      d.getUint16(at + 6, true) !== entry.flags ||
      d.getUint16(at + 8, true) !== entry.method
    )
      throw invalidFile();
    const length = d.getUint16(at + 26, true),
      extra = d.getUint16(at + 28, true),
      data = at + 30 + length + extra;
    if (data > start || utf8.decode(bytes.subarray(at + 30, at + 30 + length)) !== entry.name)
      throw invalidFile();
    entry.end = data + entry.size;
    const boundary = sorted[i + 1]?.offset ?? start;
    if (entry.end > boundary) throw invalidFile();
    if (entry.flags & 8) {
      const descriptor = boundary - entry.end;
      if (descriptor !== 12 && descriptor !== 16) throw invalidFile();
      let p = entry.end;
      if (descriptor === 16) {
        if (d.getUint32(p, true) !== 0x08074b50) throw invalidFile();
        p += 4;
      }
      if (
        d.getUint32(p, true) !== entry.crc ||
        d.getUint32(p + 4, true) !== entry.size ||
        d.getUint32(p + 8, true) !== entry.inflated
      )
        throw invalidFile();
    } else if (
      entry.end !== boundary ||
      d.getUint32(at + 14, true) !== entry.crc ||
      d.getUint32(at + 18, true) !== entry.size ||
      d.getUint32(at + 22, true) !== entry.inflated
    )
      throw invalidFile();
    next = boundary;
  }
  if (next !== start) throw invalidFile();
  return entries;
}

export async function inspectArchive(
  bytes: Uint8Array,
  signal?: AbortSignal,
  maxInflated: number = IMPORT_LIMITS.inflated,
  deferred?: Set<string>,
): Promise<Map<string, Uint8Array>> {
  try {
    checkCancelled(signal);
    const entries = directory(bytes, maxInflated),
      byName = new Map(entries.map((e) => [e.name, e])),
      seen = new Set<string>(),
      parts = new Map<string, Uint8Array>();
    if (deferred) {
      let metadata = 0;
      for (const entry of entries) {
        if (/^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name)) deferred.add(entry.name);
        else metadata += entry.inflated;
      }
      if (metadata > 16 * 1024 * 1024) throw fileLimit();
    }
    let inflated = 0;
    const unzip = new Unzip((file) => {
      const expected = byName.get(file.name);
      if (!expected || seen.has(file.name) || file.compression !== expected.method)
        throw invalidFile();
      seen.add(file.name);
      const chunks: Uint8Array[] = [];
      let size = 0,
        crc = 0;
      file.ondata = (error, data, final) => {
        if (error) {
          if (typeof error === "object" && "status" in error) throw error;
          throw invalidFile();
        }
        checkCancelled(signal);
        inflated += data.length;
        size += data.length;
        if (inflated > maxInflated) {
          file.terminate();
          throw fileLimit();
        }
        crc = crc32(data, crc);
        if (!deferred?.has(file.name)) chunks.push(new Uint8Array(data));
        if (final) {
          if (size !== expected.inflated || crc !== expected.crc) throw invalidFile();
          const value = new Uint8Array(deferred?.has(file.name) ? 0 : size);
          let offset = 0;
          for (const chunk of chunks) {
            value.set(chunk, offset);
            offset += chunk.length;
          }
          parts.set(file.name, value);
          chunks.length = 0;
        }
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    for (let offset = 0; offset < bytes.length; offset += 1024) {
      checkCancelled(signal);
      unzip.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length);
      if (offset % 32768 === 0) await yieldTurn();
    }
    if (parts.size !== entries.length) throw invalidFile();
    return parts;
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) throw error;
    throw invalidFile();
  }
}
