import { enumerateDates, expandWorkPlan, monthsInRange, todayInTokyo } from "../domain/plan.js";
import { matchesApplication, verifyDay } from "../domain/readback.js";
import type {
  ApplyPlanResult,
  DefaultWorkSettings,
  ExistingDayRecord,
  PlannedOperation,
  SkippedOperation,
  WorkPlanInput,
} from "../domain/types.js";
import type { HrmosGateway } from "../http/hrmos-gateway.js";

export class PlanConflictError extends Error {}

export class HrmosService {
  constructor(
    private readonly gateway: HrmosGateway,
    private readonly defaults: DefaultWorkSettings,
  ) {}

  checkAuth() {
    return this.gateway.checkAuth();
  }

  async readPeriod(startDate: string, endDate: string) {
    const months = monthsInRange(startDate, endDate);
    const snapshots = await Promise.all(months.map((month) => this.gateway.readMonth(month)));
    return snapshots.map((snapshot) => ({
      ...snapshot,
      records: snapshot.records.filter((record) => record.date >= startDate && record.date <= endDate),
    }));
  }

  async inspectDates(dates: string[]) {
    const unique = [...new Set(dates)].sort();
    const months = [...new Set(unique.map((day) => day.slice(0, 7)))];
    const results = [];
    for (const month of months) {
      results.push(...await this.gateway.inspectDates(month, unique.filter((day) => day.startsWith(month))));
    }
    return results;
  }

  private conflictAction(
    exists: boolean,
    policy: WorkPlanInput["conflictPolicy"],
    date: string,
    kind: "attendance" | "dailyReport",
    skipped: SkippedOperation[],
  ): "create" | "overwrite" | undefined {
    if (!exists) return "create";
    if (policy === "overwrite") return "overwrite";
    if (policy === "error") {
      throw new PlanConflictError(`${date} 已存在 ${kind} 记录`);
    }
    skipped.push({ date, kind, reason: "已有记录，conflictPolicy=skip" });
    return undefined;
  }

  private planForRecord(
    day: ReturnType<typeof expandWorkPlan>[number],
    record: ExistingDayRecord | undefined,
    input: WorkPlanInput,
    planned: PlannedOperation[],
    skipped: SkippedOperation[],
  ): void {
    if (!record) {
      skipped.push({ date: day.date, kind: "day", reason: "月份页面没有找到该日期" });
      return;
    }

    if (record.isHoliday) {
      if (day.attendance || day.dailyReport) {
        skipped.push({
          date: day.date,
          kind: "day",
          reason: `HRMOS 标记为休日${record.holidayReason ? `: ${record.holidayReason}` : ""}`,
        });
      }
    } else {
      // Treat attendance and its report as a pair, including for the default skip policy.
      const paired = day.attendance && day.dailyReport;
      const missingLink = paired && (!record.workEditUrl || !record.dailyReportEditUrl);
      const partial = record.partialAttendance || (paired && record.hasAttendance !== record.hasDailyReport);
      if (missingLink || (partial && input.conflictPolicy !== "overwrite")) {
        const reason = missingLink
          ? "缺少勤怠或日报编辑链接，不能成对写入"
          : "勤怠或日报只填写了一部分，请先检查当天记录";
        if (input.conflictPolicy === "error") throw new PlanConflictError(`${day.date} ${reason}`);
        skipped.push({ date: day.date, kind: "day", reason });
        return;
      }
      if (day.attendance) {
        const action = this.conflictAction(
          record.hasAttendance,
          input.conflictPolicy,
          day.date,
          "attendance",
          skipped,
        );
        if (action && record.workEditUrl) {
          planned.push({
            kind: "attendance",
            date: day.date,
            value: day.attendance,
            targetUrl: record.workEditUrl,
            action,
          });
        } else if (action) {
          skipped.push({ date: day.date, kind: "attendance", reason: "没有勤怠编辑链接" });
        }
      }

      if (day.dailyReport) {
        const action = this.conflictAction(
          record.hasDailyReport,
          input.conflictPolicy,
          day.date,
          "dailyReport",
          skipped,
        );
        if (action && record.dailyReportEditUrl) {
          planned.push({
            kind: "dailyReport",
            date: day.date,
            value: day.dailyReport,
            targetUrl: record.dailyReportEditUrl,
            action,
          });
        } else if (action) {
          skipped.push({ date: day.date, kind: "dailyReport", reason: "没有日报编辑链接" });
        }
      }
    }

    for (const application of day.applications) {
      planned.push({
        kind: "application",
        date: day.date,
        value: application,
        targetUrl: "/work_procedure/applications/new",
        action: "create",
      });
    }
  }

  async applyPlan(input: WorkPlanInput): Promise<ApplyPlanResult> {
    const days = expandWorkPlan(input, this.defaults);
    const snapshots = await this.readPeriod(input.startDate, input.endDate);
    const records = new Map(snapshots.flatMap((snapshot) => snapshot.records).map((record) => [record.date, record]));
    const planned: PlannedOperation[] = [];
    const skipped: SkippedOperation[] = input.allowFuture
      ? []
      : enumerateDates(input.startDate, input.endDate)
        .filter((date) => date > todayInTokyo())
        .map((date) => ({ date, kind: "day" as const, reason: "未来日期，allowFuture=false" }));

    for (const day of days) {
      this.planForRecord(day, records.get(day.date), input, planned, skipped);
    }

    const result: ApplyPlanResult = {
      dryRun: input.dryRun,
      planned,
      completed: [],
      skipped,
      errors: [],
    };
    if (input.dryRun) return result;

    const attendanceByDate = new Map(days.map((day) => [day.date, day.attendance]));
    for (const [index, operation] of planned.entries()) {
      try {
        const { date } = operation;
        if (operation.kind === "application") {
          const before = await this.gateway.readApplications();
          const match = (row: typeof before[number]) => matchesApplication(row, date, operation.value);
          if (before.some(match)) throw new PlanConflictError(`${date} 已有同类申请，请先检查，不重复提交`);
          await this.gateway.submitApplication(date, operation.value);
          const previous = new Set(before.map((row) => row.id));
          const after = await this.gateway.readApplications();
          if (after.filter((row) => !previous.has(row.id) && match(row)).length !== 1) {
            throw new Error(`${date} 未能回读到唯一的新申请，请检查申请列表，勿直接重试`);
          }
        } else {
          if (operation.kind === "attendance") {
            await this.gateway.writeAttendance(operation.targetUrl, operation.value, operation.action);
          } else {
            await this.gateway.writeDailyReport(operation.targetUrl, operation.value, operation.action);
          }
          const [actual] = await this.gateway.inspectDates(date.slice(0, 7), [date]);
          verifyDay(date, actual, attendanceByDate.get(date),
            operation.kind === "dailyReport" ? operation.value : undefined);
        }
        result.completed.push(operation);
      } catch (error) {
        result.errors.push({
          operation,
          message: error instanceof Error ? error.message : String(error),
        });
        for (const remaining of planned.slice(index + 1)) {
          result.skipped.push({
            date: remaining.date,
            kind: remaining.kind,
            reason: "前一个写入失败，为避免扩大部分写入而停止",
          });
        }
        break;
      }
    }
    return result;
  }

  probe(month: string) {
    return this.gateway.probe(month);
  }
}
