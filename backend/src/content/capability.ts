import { lstatSync, readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Pool, PoolConnection } from "mysql2/promise";
import { ApiError } from "../http/errors";
import { contentSchemaStatus } from "./schema";

export interface ContentCapability {
  requiredMin: 8 | 9;
  compatibleMax: 9;
  migrateTarget: 8 | 9;
  erpWrites: boolean;
}

// HTTP can restrict the packaged profile, never promote it. Private CLI uses the profile alone.
export function httpContentCapability(): ContentCapability | undefined {
  const file = resolve(__dirname, "../../erp-module.json");
  try {
    if (lstatSync(file).isFile() && JSON.parse(readFileSync(file, "utf8")) === true)
      return undefined;
  } catch {
    // Missing or invalid site metadata leaves Website available on the rollback floor.
  }
  return { requiredMin: 8, compatibleMax: 9, migrateTarget: 8, erpWrites: false };
}

export function validateContentCapability(value: unknown): ContentCapability {
  if (!value || typeof value !== "object") throw new Error("Invalid content capability");
  const data = value as Record<string, unknown>;
  if (
    Object.keys(data).sort().join(",") !== "compatibleMax,erpWrites,migrateTarget,requiredMin" ||
    data.compatibleMax !== 9 ||
    !(
      (data.requiredMin === 8 && data.migrateTarget === 8 && data.erpWrites === false) ||
      (data.requiredMin === 9 && data.migrateTarget === 9 && data.erpWrites === true)
    )
  )
    throw new Error("Invalid content capability");
  return { ...data } as unknown as ContentCapability;
}

let packagedCapability: { key: string; value: Promise<ContentCapability> } | undefined;

export async function readContentCapability(directory: string): Promise<ContentCapability> {
  if (resolve(directory) !== resolve(__dirname, "../..")) return readCapabilityFile(directory);
  const info = await lstat(join(directory, "content-capability.json"), { bigint: true });
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid content capability file");
  const key = JSON.stringify([info.ino, info.size, info.mtimeMs, info.ctimeNs].map(String));
  const cached =
    packagedCapability?.key === key
      ? packagedCapability
      : {
          key,
          value: readCapabilityFile(directory).then((capability) => Object.freeze(capability)),
        };
  packagedCapability = cached;
  try {
    return await cached.value;
  } catch (error) {
    if (packagedCapability === cached) packagedCapability = undefined;
    throw error;
  }
}

async function readCapabilityFile(directory: string): Promise<ContentCapability> {
  const file = join(directory, "content-capability.json");
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid content capability file");
  return validateContentCapability(JSON.parse(await readFile(file, "utf8")));
}

export async function erpReady(
  connection: Pool | PoolConnection,
  profile?: ContentCapability,
): Promise<boolean> {
  try {
    const capability =
      profile === undefined
        ? await readContentCapability(join(__dirname, "../.."))
        : validateContentCapability(profile);
    if (!capability.erpWrites) return false;
  } catch {
    return false;
  }
  try {
    const status = await contentSchemaStatus(
      connection,
      join(__dirname, "../../content-migrations"),
    );
    return status.state === "complete" && status.installedVersion === 9;
  } catch {
    throw new ApiError(503, "SERVICE_UNAVAILABLE", "Dịch vụ tạm thời không khả dụng");
  }
}

export async function assertErpReady(
  connection: Pool | PoolConnection,
  profile?: ContentCapability,
): Promise<void> {
  if (await erpReady(connection, profile).catch(() => false)) return;
  throw new ApiError(503, "ERP_NOT_READY", "Dịch vụ kinh doanh chưa sẵn sàng");
}
