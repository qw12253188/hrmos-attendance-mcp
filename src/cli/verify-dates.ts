import { loadConfig } from "../config.js";
import { HrmosWebClient } from "../http/hrmos-client.js";

const month = process.argv[2];
const dates = process.argv.slice(3);
if (!month || dates.length === 0) {
  throw new Error("用法: npm run verify-dates -- YYYY-MM YYYY-MM-DD [YYYY-MM-DD ...]");
}

const client = new HrmosWebClient(await loadConfig());
const result = await client.inspectDates(month, dates);
console.log(JSON.stringify(result, null, 2));
