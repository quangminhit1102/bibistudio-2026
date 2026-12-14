import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";

const hostLock = "/tmp/bibi-erp-p1-host-v1.lock";

export async function withErpP1RunLock(work) {
  if (process.platform !== "linux") throw new Error("ERP P1 requires the Linux host run lock");
  const lock = await open(
    hostLock,
    constants.O_RDONLY | constants.O_CREAT | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    const stat = await lock.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid ERP P1 host run lock");
    // Never unlink: every checkout must lock the same inode. The kernel releases it on exit.
    await new Promise((resolve, reject) => {
      const child = spawn("flock", ["-xn", "-E", "75", "3"], {
        stdio: ["ignore", "ignore", "ignore", lock.fd],
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) resolve();
        else if (code === 75)
          reject(Object.assign(new Error("ERP_P1_RUN_BUSY"), { code: "ERP_P1_RUN_BUSY" }));
        else reject(new Error("ERP P1 host lock unavailable"));
      });
    });
    return await work();
  } finally {
    await lock.close();
  }
}
