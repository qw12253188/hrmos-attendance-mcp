import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { HrmosService } from "../application/hrmos-service.js";
import { loadConfig } from "../config.js";
import { WorkPlanInputSchema } from "../domain/types.js";
import { HrmosWebClient } from "../http/hrmos-client.js";

const inputPath = process.argv[2];
const mode = process.argv[3];
if (!inputPath || (mode && mode !== "--preview" && mode !== "--apply") || process.argv.length > 4) {
  throw new Error("用法: npm run apply-plan -- path/to/plan.json [--preview | --apply]");
}

const raw = JSON.parse(await readFile(resolve(inputPath), "utf8")) as unknown;
const plan = WorkPlanInputSchema.parse(raw);
if (mode) plan.dryRun = mode === "--preview";
const config = await loadConfig();
const service = new HrmosService(new HrmosWebClient(config), config.defaults);
const result = await service.applyPlan(plan);
console.log(JSON.stringify(result, null, 2));
if (result.errors.length > 0) process.exitCode = 1;
