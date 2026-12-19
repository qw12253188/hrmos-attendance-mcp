import { HrmosService } from "../application/hrmos-service.js";
import { loadConfig } from "../config.js";
import { WorkPlanInputSchema } from "../domain/types.js";
import { HrmosWebClient } from "../http/hrmos-client.js";

const startDate = process.argv[2];
const endDate = process.argv[3] ?? startDate;
if (!startDate || !endDate) {
  throw new Error("用法: npm run dry-run -- YYYY-MM-DD [YYYY-MM-DD]");
}

const config = await loadConfig();
const service = new HrmosService(new HrmosWebClient(config), config.defaults);
const plan = WorkPlanInputSchema.parse({ startDate, endDate, dryRun: true });
const result = await service.applyPlan(plan);

const countByKind = (items: Array<{ kind: string }>) => Object.fromEntries(
  ["attendance", "dailyReport", "application"].map((kind) => [
    kind,
    items.filter((item) => item.kind === kind).length,
  ]),
);

console.log(JSON.stringify({
  dryRun: result.dryRun,
  period: { startDate, endDate },
  plannedCount: result.planned.length,
  plannedByKind: countByKind(result.planned),
  planned: result.planned.map((operation) => ({
    date: operation.date,
    kind: operation.kind,
    action: operation.action,
  })),
  skippedCount: result.skipped.length,
  skipped: result.skipped,
  errors: result.errors,
}, null, 2));
