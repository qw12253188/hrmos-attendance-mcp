import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { HrmosService } from "../application/hrmos-service.js";
import { loadConfig } from "../config.js";
import { HrmosWebClient } from "../http/hrmos-client.js";

const month = process.argv[2] ?? new Date().toISOString().slice(0, 7);
if (!/^\d{4}-\d{2}$/.test(month)) {
  throw new Error("用法: npm run probe -- YYYY-MM");
}

const config = await loadConfig();
const service = new HrmosService(new HrmosWebClient(config), config.defaults);
const result = await service.probe(month);
const outputPath = resolve(`hrmos-probe-${month}.json`);
await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
console.log(outputPath);
