import { createHash } from "node:crypto";
import { mkdir, lstat, readFile, rename, writeFile, rm } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../../http/errors";
import { getJob, transaction, partSize, conflict, type Job } from "./store";

export async function jobDirectory(id: string) {
  const root =
    process.env.ERP_EXCEL_DIRECTORY ?? join(tmpdir(), "bibi-excel-" + process.getuid?.());
  if (!isAbsolute(root) || !/^[-0-9a-f]{36}$/.test(id)) throw conflict();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stat = await lstat(root);
  if (
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  )
    throw new Error("Private Excel directory required");
  return join(root, id);
}

export async function savePart(
  c: PoolConnection,
  id: string,
  actor: string,
  index: number,
  data: Buffer,
  sha256: string,
) {
  if (data.length > partSize) throw new ApiError(413, "EXCEL_PART_TOO_LARGE", "Phần tải quá lớn");
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    createHash("sha256").update(data).digest("hex") !== sha256
  )
    throw conflict();
  return transaction(c, async () => {
    const job = await getJob(c, id, actor, true);
    if (
      !["uploading", "uploaded"].includes(job.state) ||
      !data.length ||
      data.length !== Math.min(partSize, job.size - index * partSize)
    )
      throw conflict();
    const [[saved]] = await c.execute<RowDataPacket[]>(
      "SELECT sha256 FROM excel_parts WHERE job_id=? AND part_index=?",
      [job.id, index],
    );
    if (saved && saved.sha256 !== sha256) throw conflict();
    const dir = await jobDirectory(job.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, String(index));
    // A prior worker may have died between atomic rename and database commit.
    const prior = await readFile(file).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (prior && !prior.equals(data)) throw conflict();
    if (!prior) {
      const temp = file + ".tmp";
      await rm(temp, { force: true });
      await writeFile(temp, data, { mode: 0o600, flag: "wx", flush: true });
      await rename(temp, file);
    }
    if (!saved) {
      await c.execute("INSERT INTO excel_parts VALUES(?,?,?,?)", [
        job.id,
        index,
        data.length,
        sha256,
      ]);
      const state = job.missingParts.length === 1 ? "uploaded" : "uploading";
      await c.execute(
        "UPDATE excel_jobs SET version=version+1,state=?,expires_at=UTC_TIMESTAMP(3)+INTERVAL 1 DAY WHERE id=?",
        [state, job.id],
      );
    }
    return getJob(c, id, actor);
  });
}

export async function openWorkbook(job: Job): Promise<Readable> {
  if (job.missingParts.length || job.bytes !== job.size) throw conflict();
  const dir = await jobDirectory(job.id);
  const whole = createHash("sha256");
  const hashes: string[] = [];
  for (let i = 0; i < Math.ceil(job.size / partSize); i++) {
    const part = await readFile(join(dir, String(i)));
    if (part.length !== Math.min(partSize, job.size - i * partSize)) throw conflict();
    whole.update(part);
    hashes.push(createHash("sha256").update(part).digest("hex"));
  }
  if (whole.digest("hex") !== job.sha256)
    throw new ApiError(409, "EXCEL_HASH", "Nội dung tệp không khớp");
  async function* stream() {
    for (const [i, hash] of hashes.entries()) {
      const part = await readFile(join(dir, String(i)));
      if (createHash("sha256").update(part).digest("hex") !== hash) throw conflict();
      yield part;
    }
  }
  return Readable.from(stream(), { objectMode: false });
}
