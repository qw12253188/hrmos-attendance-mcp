import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HrmosService } from "./application/hrmos-service.js";
import { IsoDateSchema, WorkPlanInputSchema } from "./domain/types.js";

function toolResult(value: unknown) {
  const structuredContent = value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : { result: value };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    structuredContent,
  };
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

export function createMcpServer(service: HrmosService): McpServer {
  const server = new McpServer({
    name: "hrmos-attendance-mcp",
    version: "0.1.0",
  });

  server.registerTool(
    "hrmos_check_auth",
    {
      title: "检查 HRMOS 登录",
      description: "检查纯 HTTP 会话是否可用，以及是否已经配置运行时凭据。不会修改 HRMOS。",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        return toolResult(await service.checkAuth());
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "hrmos_read_period",
    {
      title: "读取 HRMOS 勤怠期间",
      description: "读取指定日期范围的勤怠、日报存在状态和休日信息。不会修改 HRMOS。",
      inputSchema: z.object({
        startDate: IsoDateSchema.describe("开始日期，YYYY-MM-DD"),
        endDate: IsoDateSchema.describe("结束日期，YYYY-MM-DD"),
      }).refine((value) => value.startDate <= value.endDate, {
        message: "startDate 不能晚于 endDate",
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ startDate, endDate }) => {
      try {
        return toolResult(await service.readPeriod(startDate, endDate));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "hrmos_inspect_dates",
    {
      title: "核对指定日期的勤怠和日报",
      description: "只读。逐日查看上下班、休息时段、多行日报及部分勤怠标记；缺失的日期不能视为空白。",
      inputSchema: z.object({ dates: z.array(IsoDateSchema).min(1).max(31) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ dates }) => {
      try {
        return toolResult(await service.inspectDates(dates));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "hrmos_apply_plan",
    {
      title: "批量填写 HRMOS",
      description: [
        "按日期范围批量填写勤怠和日报，也可提交休假等届出。",
        "工作时间、休息和默认项目来自使用者本机配置。先预演核对实际值。",
        "周末和 HRMOS 标记的休日会跳过；overrides 可覆盖单日。默认只预演；获用户明确授权后 dryRun=false 才会提交。",
        "未来日期默认跳过；只有明确要求时才设置 allowFuture=true。",
        "conflictPolicy 默认为 skip，不覆盖已有记录。",
        "breaks 可传完整的一至两段休息；附加工作行会从未指定工时的主项目中扣除，休假行除外。",
        "默认跳过不完整的勤怠/日报对。写后逐项回读，异常即停；completed 表示已核实，申请不等于已批准。",
      ].join(" "),
      inputSchema: WorkPlanInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      try {
        const parsed = WorkPlanInputSchema.parse(input);
        const result = await service.applyPlan(parsed);
        return { ...toolResult(result), isError: result.errors.length > 0 };
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}
