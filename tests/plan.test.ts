import { describe, expect, it } from "vitest";
import { calculateWorkMinutes, expandWorkPlan } from "../src/domain/plan.js";
import { WorkPlanInputSchema, type DefaultWorkSettings } from "../src/domain/types.js";

const defaults: DefaultWorkSettings = {
  leaveProjectCodes: ["DEMO-LEAVE"],
  attendance: { clockIn: "09:00", clockOut: "18:00", breakMinutes: 60, breakStart: "12:00" },
  dailyReport: { projectCode: "DEMO001", projectName: "社内作業", content: "社内作業" },
};

describe("expandWorkPlan", () => {
  const day = { startDate: "2026-08-03", endDate: "2026-08-03" };
  const breaks = [{ start: "12:00", end: "13:00" }, { start: "17:30", end: "18:00" }];
  it("deducts two breaks and only worked additional rows from the main project", () => {
    const input = WorkPlanInputSchema.parse({
      ...day, attendance: { clockOut: "21:15", breaks },
      dailyReport: { projectCode: "ABC", additionalRows: [
        { projectCode: "DEMO001", content: "会議", workMinutes: 60 },
        { projectCode: "DEMO-LEAVE", content: "有休", workMinutes: 180 },
      ] },
    });
    const [plan] = expandWorkPlan(input, defaults);
    expect(plan?.attendance).toMatchObject({ breaks, breakMinutes: 90 });
    expect(calculateWorkMinutes(plan!.attendance!)).toBe(645);
    expect(plan?.dailyReport?.workMinutes).toBe(585);
    expect(plan?.dailyReport?.projectName).toBeUndefined();
  });

  it("rejects ambiguous, out-of-shift and overlapping breaks", () => {
    expect(() => WorkPlanInputSchema.parse({ ...day, attendance: { breaks, breakMinutes: 30 } })).toThrow();
    expect(() => WorkPlanInputSchema.parse({ ...day, attendance: { breaks: [...breaks, breaks[0]] } })).toThrow();
    for (const extra of [{ start: "12:30", end: "13:15" }, { start: "17:50", end: "18:20" }]) {
      const input = WorkPlanInputSchema.parse({ ...day, attendance: { breaks: [breaks[0], extra] } });
      expect(() => expandWorkPlan(input, defaults)).toThrow("休息时段");
    }
  });

  it("respects a single-day exception to recurring breaks and custom defaults", () => {
    const input = WorkPlanInputSchema.parse({
      ...day, attendance: { breaks }, overrides: [{ date: day.startDate, attendance: { breakMinutes: 0 } }],
    });
    expect(expandWorkPlan(input, defaults)[0]?.dailyReport?.workMinutes).toBe(540);
    const custom = { ...defaults, attendance: { ...defaults.attendance, breakMinutes: 45 } };
    expect(expandWorkPlan(WorkPlanInputSchema.parse({ ...day, attendance: { clockIn: "10:00" } }), custom)[0]?.dailyReport?.workMinutes).toBe(435);
  });
  it("expands weekdays, skips weekend, and applies a single-day override", () => {
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-03",
      endDate: "2026-08-09",
      overrides: [{ date: "2026-08-04", attendance: { clockIn: "09:00", clockOut: "19:00" } }],
      dryRun: true,
    });
    const days = expandWorkPlan(input, defaults);

    expect(days.map((day) => day.date)).toEqual([
      "2026-08-03",
      "2026-08-04",
      "2026-08-05",
      "2026-08-06",
      "2026-08-07",
    ]);
    expect(days[1]?.attendance).toMatchObject({ clockIn: "09:00", clockOut: "19:00", breakMinutes: 60 });
    expect(days[1]?.dailyReport?.workMinutes).toBe(540);
  });

  it("rejects attendance without a daily report", () => {
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-08",
      endDate: "2026-08-09",
      overrides: [{ date: "2026-08-08", attendance: { clockIn: "09:00", clockOut: "12:00" } }],
      dailyReport: false,
      dryRun: true,
    });
    expect(() => expandWorkPlan(input, defaults)).toThrow("已填写上班时间，但缺少日报");
  });

  it("rejects a daily-report duration that differs from worked time", () => {
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-04",
      endDate: "2026-08-04",
      attendance: false,
      dailyReport: false,
      overrides: [{
        date: "2026-08-04",
        attendance: { clockIn: "12:00", clockOut: "18:00", breakMinutes: 60 },
        dailyReport: { projectCode: "DEMO001", content: "テスト業務", workMinutes: 480 },
      }],
      dryRun: true,
    });
    expect(() => expandWorkPlan(input, defaults)).toThrow("工作日报工时 480 分钟与实际工作 300 分钟不一致");
  });

  it("allows an approved-leave row in addition to matching worked time", () => {
    const input = WorkPlanInputSchema.parse({
      startDate: "2026-08-04",
      endDate: "2026-08-04",
      attendance: false,
      dailyReport: false,
      overrides: [{
        date: "2026-08-04",
        attendance: { clockIn: "12:00", clockOut: "18:00", breakMinutes: 60 },
        dailyReport: {
          projectCode: "DEMO001",
          content: "テスト業務",
          workMinutes: 300,
          additionalRows: [{ projectCode: "DEMO-LEAVE", content: "休暇サンプル", workMinutes: 180 }],
        },
      }],
      dryRun: true,
    });
    const [day] = expandWorkPlan(input, defaults);
    expect(day?.dailyReport?.additionalRows?.[0]?.workMinutes).toBe(180);
  });

  it("calculates overnight work minutes", () => {
    expect(calculateWorkMinutes({
      clockIn: "22:00",
      clockOut: "06:00",
      breakMinutes: 60,
      breakStart: "00:00",
    })).toBe(420);
  });

  it("does not plan future dates unless explicitly allowed", () => {
    const blocked = WorkPlanInputSchema.parse({
      startDate: "2099-01-05",
      endDate: "2099-01-05",
      dryRun: true,
    });
    const allowed = WorkPlanInputSchema.parse({
      startDate: "2099-01-05",
      endDate: "2099-01-05",
      allowFuture: true,
      dryRun: true,
    });
    expect(expandWorkPlan(blocked, defaults)).toEqual([]);
    expect(expandWorkPlan(allowed, defaults)).toHaveLength(1);
  });
});
