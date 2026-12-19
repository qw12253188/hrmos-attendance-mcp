import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { HrmosService } from "../src/application/hrmos-service.js";
import type { DefaultWorkSettings, MonthSnapshot } from "../src/domain/types.js";
import type { AuthStatus, HrmosGateway } from "../src/http/hrmos-gateway.js";
import { createMcpServer } from "../src/server.js";

const defaults: DefaultWorkSettings = {
  attendance: { clockIn: "09:00", clockOut: "18:00", breakMinutes: 60, breakStart: "12:00" },
  dailyReport: { projectCode: "DEMO001", projectName: "社内作業", content: "社内作業" },
};

class ReadOnlyGateway implements HrmosGateway {
  async checkAuth(): Promise<AuthStatus> {
    return { authenticated: true, baseUrl: "https://p.ieyasu.co", loginRequired: false, detail: "ok" };
  }
  async readMonth(month: string): Promise<MonthSnapshot> {
    return { month, records: [] };
  }
  async inspectDates() { return []; }
  async readApplications() { return []; }
  async writeAttendance(): Promise<void> {}
  async writeDailyReport(): Promise<void> {}
  async submitApplication(): Promise<void> {}
  async probe(): Promise<object> { return {}; }
}

describe("MCP server", () => {
  it("advertises all tools and serves a read-only call over MCP transport", async () => {
    const server = createMcpServer(new HrmosService(new ReadOnlyGateway(), defaults));
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
      "hrmos_apply_plan",
      "hrmos_check_auth",
      "hrmos_inspect_dates",
      "hrmos_read_period",
    ]);

    const result = await client.callTool({ name: "hrmos_check_auth", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: expect.stringContaining('"authenticated": true') }),
    ]));
    const read = await client.callTool({ name: "hrmos_inspect_dates", arguments: { dates: ["2026-08-03"] } });
    expect(read.structuredContent).toEqual({ result: [] });
    const preview = await client.callTool({
      name: "hrmos_apply_plan",
      arguments: {
        startDate: "2026-08-03", endDate: "2026-08-03",
        attendance: { clockOut: "21:15", breaks: [{ start: "12:00", end: "13:00" }, { start: "17:30", end: "18:00" }] },
      },
    });
    expect(preview.structuredContent).toMatchObject({ dryRun: true, completed: [] });

    await client.close();
    await server.close();
  });
});
