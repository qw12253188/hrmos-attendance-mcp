import { describe, expect, it } from "vitest";
import { HrmosService, PlanConflictError } from "../src/application/hrmos-service.js";
import {
  WorkPlanInputSchema, type ApplicationRecord, type DayInspection, type DefaultWorkSettings, type MonthSnapshot,
} from "../src/domain/types.js";
import type { AuthStatus, HrmosGateway } from "../src/http/hrmos-gateway.js";

const defaults: DefaultWorkSettings = {
  attendance: { clockIn: "09:00", clockOut: "18:00", breakMinutes: 60, breakStart: "12:00" },
  dailyReport: { projectCode: "DEMO001", projectName: "社内作業", content: "社内作業" },
};

class FakeGateway implements HrmosGateway {
  writes: string[] = [];
  failKind?: string;
  reads: DayInspection[][] = [];
  applications: ApplicationRecord[][] = [];

  constructor(private readonly snapshot: MonthSnapshot) {}

  async checkAuth(): Promise<AuthStatus> {
    return { authenticated: true, baseUrl: "https://p.ieyasu.co", loginRequired: false, detail: "ok" };
  }

  async readMonth(): Promise<MonthSnapshot> {
    return this.snapshot;
  }

  async inspectDates(): Promise<DayInspection[]> {
    return this.reads.shift() ?? [];
  }

  async readApplications(): Promise<ApplicationRecord[]> {
    return this.applications.shift() ?? [];
  }

  async writeAttendance(targetUrl: string): Promise<void> {
    if (this.failKind === "attendance") throw new Error("write failed");
    this.writes.push(`attendance:${targetUrl}`);
  }

  async writeDailyReport(targetUrl: string): Promise<void> {
    if (this.failKind === "dailyReport") throw new Error("write failed");
    this.writes.push(`dailyReport:${targetUrl}`);
  }

  async submitApplication(date: string): Promise<void> {
    if (this.failKind === "application") throw new Error("write failed");
    this.writes.push(`application:${date}`);
  }

  async probe(): Promise<object> {
    return {};
  }
}

const snapshot: MonthSnapshot = {
  month: "2026-08",
  records: [
    {
      date: "2026-08-03",
      isHoliday: false,
      hasAttendance: false,
      hasDailyReport: false,
      workEditUrl: "https://p.ieyasu.co/works/1/edit",
      dailyReportEditUrl: "https://p.ieyasu.co/daily_reports/1/edit",
    },
    {
      date: "2026-08-04",
      isHoliday: false,
      hasAttendance: true,
      hasDailyReport: true,
      workEditUrl: "https://p.ieyasu.co/works/2/edit",
      dailyReportEditUrl: "https://p.ieyasu.co/daily_reports/2/edit",
    },
    {
      date: "2026-08-05",
      isHoliday: true,
      holidayReason: "休日",
      hasAttendance: false,
      hasDailyReport: false,
      workEditUrl: "https://p.ieyasu.co/works/3/edit",
      dailyReportEditUrl: "https://p.ieyasu.co/daily_reports/3/edit",
    },
  ],
};

describe("HrmosService", () => {
  const date = "2026-08-03";
  const span = { startDate: date, endDate: date, dryRun: false };
  const worked: DayInspection = {
    date, isHoliday: false, partialAttendance: false, hasAttendance: true, hasDailyReport: false,
    attendance: {
      clockIn: "9:00", clockOut: "18:00", breakStart: "12:00", breakEnd: "13:00",
      breaks: [{ start: "12:00", end: "13:00" }], notes: "",
    },
    dailyReport: null,
  };
  const row = { index: 0, projectLabel: "DEMO001 社内作業", projectId: "2", content: "社内作業", workTime: "8:00" };
  const complete: DayInspection = { ...worked, hasDailyReport: true, dailyReport: { ...row, rows: [row] } };

  it("makes a missing dryRun a preview, never a write", async () => {
    const g = new FakeGateway(snapshot);
    const res = await new HrmosService(g, defaults).applyPlan(WorkPlanInputSchema.parse({ startDate: date, endDate: date }));
    expect(res.dryRun).toBe(true);
    expect(res.planned).toHaveLength(2);
    expect(g.writes).toEqual([]);
  });

  it.each([
    { hasAttendance: true }, { hasDailyReport: true },
    { hasAttendance: true, hasDailyReport: true, partialAttendance: true },
    { dailyReportEditUrl: "" }, { workEditUrl: "" },
  ])("does not create the other half of a pair: %o", async (change) => {
    const gateway = new FakeGateway({ month: snapshot.month, records: [{ ...snapshot.records[0]!, ...change }] });
    const service = new HrmosService(gateway, defaults);
    const result = await service.applyPlan(WorkPlanInputSchema.parse(span));
    expect(result.planned).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ kind: "day", date })]);
    await expect(service.applyPlan(WorkPlanInputSchema.parse({ ...span, conflictPolicy: "error" })))
      .rejects.toBeInstanceOf(PlanConflictError);
    expect(gateway.writes).toEqual([]);
  });

  it("stops before the report and subsequent days if a successful POST silently writes nothing", async () => {
    const gateway = new FakeGateway(snapshot);
    const result = await new HrmosService(gateway, defaults).applyPlan(WorkPlanInputSchema.parse({
      ...span, endDate: "2026-08-04", conflictPolicy: "overwrite",
    }));
    expect(gateway.writes).toHaveLength(1);
    expect(result.completed).toEqual([]);
    expect(result.errors[0]?.message).toContain("回读");
    expect(result.skipped).toHaveLength(3);
  });

  it("only completes both writes after reading back both stages", async () => {
    const gateway = new FakeGateway(snapshot);
    gateway.reads.push([worked], [complete]);
    const result = await new HrmosService(gateway, defaults).applyPlan(WorkPlanInputSchema.parse(span));
    expect(result.completed.map((o) => o.kind)).toEqual(["attendance", "dailyReport"]);
    expect(gateway.reads).toHaveLength(0);
    expect(result.errors).toEqual([]);
  });

  it.each([
    { projectLabel: "DEMO0010 社内作業" }, { projectLabel: "DEMO001 別作業" },
    { content: "unexpected" }, { workTime: "07:45" },
  ])("reports the partial save if the report differs: %o", async (patch) => {
    const gateway = new FakeGateway(snapshot);
    gateway.reads.push([worked], [{ ...complete, dailyReport: { ...row, rows: [{ ...row, ...patch }] } }]);
    const result = await new HrmosService(gateway, defaults).applyPlan(WorkPlanInputSchema.parse(span));
    expect(result.completed.map((o) => o.kind)).toEqual(["attendance"]);
    expect(result.errors[0]?.message).toContain("日报第 1 行");
  });

  it("checks attendance again after saving the report", async () => {
    const gateway = new FakeGateway(snapshot);
    gateway.reads.push([worked], [{ ...complete, attendance: { ...worked.attendance!, clockOut: "18:15" } }]);
    const result = await new HrmosService(gateway, defaults).applyPlan(WorkPlanInputSchema.parse(span));
    expect(result.errors[0]?.message).toContain("下班时间");
  });

  it("verifies a new leave request and never treats an existing request as one just submitted", async () => {
    const app = { id: "1", text: "夏季休暇", startDate: date, endDate: date };
    const input = WorkPlanInputSchema.parse({
      ...span, attendance: false, dailyReport: false,
      overrides: [{ date, applications: [{ applicationType: "夏季休暇" }] }],
    });
    const gateway = new FakeGateway(snapshot);
    const service = new HrmosService(gateway, defaults);
    gateway.applications.push([], [app], [app], [], []);
    expect((await service.applyPlan(input)).completed).toHaveLength(1);
    expect((await service.applyPlan(input)).errors[0]?.message).toContain("不重复提交");
    expect(gateway.writes).toHaveLength(1);
    expect((await service.applyPlan(input)).errors[0]?.message).toContain("未能回读");
  });
  it("builds an idempotent dry-run plan and skips existing records and holidays", async () => {
    const gateway = new FakeGateway(snapshot);
    const service = new HrmosService(gateway, defaults);
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-03",
      endDate: "2026-08-05",
      dryRun: true,
    });
    const result = await service.applyPlan(input);

    expect(result.planned.map((operation) => operation.kind)).toEqual(["attendance", "dailyReport"]);
    expect(result.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: "2026-08-04", kind: "attendance" }),
      expect.objectContaining({ date: "2026-08-04", kind: "dailyReport" }),
      expect.objectContaining({ date: "2026-08-05", kind: "day" }),
    ]));
    expect(gateway.writes).toEqual([]);
  });

  it("stops the batch after the first write error", async () => {
    const gateway = new FakeGateway(snapshot);
    gateway.failKind = "attendance";
    const service = new HrmosService(gateway, defaults);
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-03",
      endDate: "2026-08-03",
      dryRun: false,
    });
    const result = await service.applyPlan(input);

    expect(result.errors).toHaveLength(1);
    expect(result.completed).toHaveLength(0);
    expect(result.skipped).toContainEqual(expect.objectContaining({ kind: "dailyReport" }));
  });

  it("allows explicit overwrite policy", async () => {
    const gateway = new FakeGateway(snapshot);
    const service = new HrmosService(gateway, defaults);
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-04",
      endDate: "2026-08-04",
      conflictPolicy: "overwrite",
      dryRun: true,
    });
    const result = await service.applyPlan(input);

    expect(result.planned.every((operation) => operation.action === "overwrite")).toBe(true);
  });
});
