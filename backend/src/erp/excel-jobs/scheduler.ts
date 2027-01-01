import type { Pool } from "mysql2/promise";
import { cleanupJobs } from "./cleanup";
import { limits } from "./policy";

// One timer per live worker. Expired rows are skipped while another worker holds their lock.
const scheduled = new WeakSet<Pool>();
export function scheduleCleanup(pool: Pool) {
  if (scheduled.has(pool) || !Object.keys(limits()).length) return;
  scheduled.add(pool);
  const reference = new WeakRef(pool);
  let busy = false;
  const timer = setInterval(async () => {
    const live = reference.deref();
    if (!live) {
      clearInterval(timer);
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const c = await live.getConnection();
      try {
        await cleanupJobs(c);
      } finally {
        c.release();
      }
    } catch (error) {
      if (error instanceof Error && error.message === "Pool is closed.") {
        clearInterval(timer);
        return;
      }
      console.warn("Excel cleanup could not complete");
    } finally {
      busy = false;
    }
  }, 60000);
  timer.unref();
}
