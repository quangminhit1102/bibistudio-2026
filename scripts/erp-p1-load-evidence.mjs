import { createHash } from "node:crypto";

export const budgets = {
  search: [300, 1000],
  price: [300, 1000],
  history: [300],
  monthly: [800, 2000],
  confirm: [1000, 3000],
  writeTx: [200],
};

export function describeSeed(scale, years, seed) {
  if (![10, 100].includes(scale) || ![1, 5].includes(years) || !Number.isSafeInteger(seed))
    throw new Error("Invalid ERP load seed options");
  return seedShape(389 * scale * years, 4216 * scale * years, 67 * scale, 29 * scale, years, seed);
}

export function seedShape(orders, lines, skus, customers, years, seed) {
  const shape = {
    orders,
    lines,
    skus,
    customers,
    years,
    seed,
    lineVersions: lines * 3,
    hotCustomerOrders: orders / 2,
    hotSkuLines: lines / 5,
  };
  const seedHash = createHash("sha256")
    .update(JSON.stringify(["erp-load-v1", shape]))
    .digest("hex");
  return { ...shape, seedHash };
}

const positiveCount = (value) => Number.isSafeInteger(value) && value > 0;
const nonnegativeCount = (value) => Number.isSafeInteger(value) && value >= 0;

export function exactSamples() {
  const samples = [];
  return {
    add: (ms) => samples.push(ms),
    summary() {
      samples.sort((a, b) => a - b);
      const count = samples.length;
      const at = (rank) => samples[Math.ceil(count * rank) - 1] ?? null;
      return { count, p95: at(0.95), p99: at(0.99), max: at(1) ?? 0 };
    },
  };
}
const within = (value, limit) => Number.isFinite(value) && value >= 0 && value <= limit;
const hasSamples = (sample) =>
  positiveCount(sample?.count) && within(sample.p95, sample.p99) && Number.isFinite(sample.p99);

export function exportTargetElapsed(worker) {
  if (!within(worker?.targetMs, worker?.actualMs) || !Number.isFinite(worker.actualMs)) return null;
  if (!Number.isFinite(worker.wallMs) || worker.wallMs < worker.actualMs) return null;
  return worker.targetMs + (worker.wallMs - worker.actualMs);
}

export function loadGates(result) {
  const { operations, baselineOperations, exportWorker, resource, errors } = result;
  const baseline = operations?.websiteBaseline;
  const website = operations?.website;
  const baselineConfirms = baselineOperations?.confirm?.count;
  const confirms = operations?.confirm?.count;
  return {
    duration:
      Number.isSafeInteger(result.requestedSeconds) &&
      result.requestedSeconds >= 1800 &&
      Number.isFinite(result.actualSeconds) &&
      result.actualSeconds >= result.requestedSeconds,
    ...Object.fromEntries(
      Object.entries(budgets).map(([op, [p95, p99]]) => {
        const sample = operations?.[op];
        return [
          op,
          hasSamples(sample) && sample.p95 <= p95 && (p99 === undefined || sample.p99 <= p99),
        ];
      }),
    ),
    website:
      hasSamples(baseline) &&
      hasSamples(website) &&
      baseline.p95 > 0 &&
      website.p95 <= baseline.p95 * 1.1,
    export:
      positiveCount(result.exported) &&
      result.exported >= 42160 &&
      result.exported === result.seed?.lines / result.seed?.years &&
      exportWorker?.count === result.exported &&
      exportWorker.peakRssBytes === result.exportProcessPeakBytes &&
      exportTargetElapsed(exportWorker) === result.exportTargetMs &&
      within(result.exportTargetMs, 30000) &&
      positiveCount(result.exportProcessPeakBytes) &&
      result.exportProcessPeakBytes <= 128 * 1024 ** 2,
    aggregates:
      nonnegativeCount(baselineConfirms) &&
      positiveCount(confirms) &&
      result.writeChecks === baselineConfirms + confirms &&
      result.mismatches === 0,
    errors:
      errors != null &&
      Object.getPrototypeOf(errors) === Object.prototype &&
      Object.keys(errors).length === 0,
    jobs:
      result.maxConcurrentJobs === 1 &&
      result.maxConcurrentImportWriters === 1 &&
      result.maxConcurrentExports === 1 &&
      positiveCount(result.importChunks) &&
      positiveCount(result.exported),
    backupEvidence: resource?.backup?.status === "measured" && positiveCount(resource.backup.bytes),
  };
}
