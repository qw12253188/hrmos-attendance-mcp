import type {
  AttendanceInput,
  BreakInterval,
  DailyReportInput,
  DefaultWorkSettings,
  ExpandedDayPlan,
  WorkPlanInput,
} from "./types.js";

type Patch<T> = { [K in keyof T]?: T[K] | undefined };

function mergeDefined<T extends object>(base: T, patch: Patch<T>): T {
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Patch<T>;
  return { ...base, ...defined };
}

function parseLocalDate(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`Invalid date: ${date}`);
  }
  return new Date(Date.UTC(year, month - 1, day));
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function enumerateDates(startDate: string, endDate: string): string[] {
  const current = parseLocalDate(startDate);
  const end = parseLocalDate(endDate);
  const dates: string[] = [];

  while (current <= end) {
    dates.push(formatDate(current));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

export function todayInTokyo(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function mergeAttendance(
  base: AttendanceInput,
  input: false | Patch<AttendanceInput>,
): AttendanceInput | undefined {
  if (input === false) return undefined;
  const merged = mergeDefined(base, input);
  if (input.breaks) {
    merged.breakStart = input.breaks[0]?.start ?? base.breakStart;
    merged.breakMinutes = totalBreakMinutes(merged);
  } else if (input.breakStart !== undefined || input.breakMinutes !== undefined) {
    delete merged.breaks;
  }
  return merged;
}

function mergeDailyReport(
  base: DailyReportInput,
  input: false | Patch<DailyReportInput>,
  leaveCodes: string[],
  attendance?: AttendanceInput,
): DailyReportInput | undefined {
  if (input === false) return undefined;
  const merged = mergeDefined(base, input);
  if (input.projectCode && input.projectCode !== base.projectCode && !input.projectName) {
    delete merged.projectName;
  }
  if (merged.workMinutes === undefined && attendance) {
    const extra = (merged.additionalRows ?? []).reduce((sum, row) =>
      sum + (leaveCodes.includes(row.projectCode) ? 0 : row.workMinutes ?? 0), 0);
    merged.workMinutes = calculateWorkMinutes(attendance) - extra;
    if (merged.workMinutes <= 0) throw new Error("扣除其他工作行后，主项目工时必须大于零");
  }
  return merged;
}

function minutes(time: string): number {
  const [h, m] = time.split(":");
  return Number(h) * 60 + Number(m);
}

export function formatDuration(value: number): string {
  return String(Math.floor(value / 60)).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0");
}

export function attendanceBreaks(value: AttendanceInput): BreakInterval[] {
  if (value.breaks) return value.breaks;
  if (!value.breakMinutes) return [];
  return [{ start: value.breakStart, end: formatDuration((minutes(value.breakStart) + value.breakMinutes) % 1440) }];
}

function shiftLength(value: AttendanceInput): number {
  const duration = minutes(value.clockOut) - minutes(value.clockIn);
  return duration > 0 ? duration : duration + 1440;
}

function totalBreakMinutes(value: AttendanceInput): number {
  if (!value.breaks) return value.breakMinutes;
  const offset = (time: string) => (minutes(time) - minutes(value.clockIn) + 1440) % 1440;
  let total = 0;
  let lastEnd = 0;
  for (const { start, end } of value.breaks) {
    const from = offset(start);
    const to = offset(end);
    if (from < lastEnd || to <= from || to > shiftLength(value)) {
      throw new Error("请按顺序填写班次内的休息时段，不可重叠或超出上下班时间");
    }
    total += to - from;
    lastEnd = to;
  }
  if (total > 360) throw new Error("休息时间不能超过 360 分钟");
  return total;
}

export function calculateWorkMinutes(attendance: AttendanceInput): number {
  const result = shiftLength(attendance) - totalBreakMinutes(attendance);
  if (result <= 0) throw new Error("下班时间和休息时间不能早于或等于上班时间");
  return result;
}

export function validateAttendanceReportPair(day: ExpandedDayPlan, leaveCodes: string[] = []): void {
  if (!day.attendance) return;
  if (!day.dailyReport) {
    throw new Error(`${day.date} 已填写上班时间，但缺少日报`);
  }
  const expected = calculateWorkMinutes(day.attendance);
  const rows = [day.dailyReport, ...(day.dailyReport.additionalRows ?? [])];
  const workRows = rows.filter((row) => !leaveCodes.includes(row.projectCode));
  if (workRows.some((row) => row.workMinutes === undefined)) {
    throw new Error(`${day.date} 工作日报存在未填写工时的行`);
  }
  const reportedWork = workRows.reduce((total, row) => total + (row.workMinutes ?? 0), 0);
  if (reportedWork !== expected) {
    throw new Error(
      `${day.date} 工作日报工时 ${reportedWork} 分钟与实际工作 ${expected} 分钟不一致`,
    );
  }
}

export function expandWorkPlan(
  input: WorkPlanInput,
  defaults: DefaultWorkSettings,
): ExpandedDayPlan[] {
  const excluded = new Set(input.excludeDates);
  const overrides = new Map(input.overrides.map((item) => [item.date, item]));
  const today = todayInTokyo();
  const baseAttendance = mergeAttendance(defaults.attendance, input.attendance);
  const leaveCodes = defaults.leaveProjectCodes ?? [];
  const baseDailyReport = mergeDailyReport(defaults.dailyReport, input.dailyReport, leaveCodes);

  return enumerateDates(input.startDate, input.endDate).flatMap((date) => {
    if (!input.allowFuture && date > today) return [];
    const override = overrides.get(date);
    if (excluded.has(date) || override?.skip) return [];

    const dayOfWeek = parseLocalDate(date).getUTCDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    if (input.weekdaysOnly && isWeekend && !override) return [];

    const attendance = override?.attendance === undefined
      ? baseAttendance
      : baseAttendance
        ? mergeAttendance(baseAttendance, override.attendance)
        : override.attendance === false
          ? undefined
          : mergeAttendance(defaults.attendance, override.attendance);

    const dailyReport = override?.dailyReport === undefined
      ? baseDailyReport
        ? mergeDailyReport(baseDailyReport, {}, leaveCodes, attendance)
        : undefined
      : baseDailyReport
        ? mergeDailyReport(baseDailyReport, override.dailyReport, leaveCodes, attendance)
        : override.dailyReport === false
          ? undefined
          : mergeDailyReport(defaults.dailyReport, override.dailyReport, leaveCodes, attendance);

    const day: ExpandedDayPlan = {
      date,
      ...(attendance ? { attendance } : {}),
      ...(dailyReport ? { dailyReport } : {}),
      applications: override?.applications ?? [],
    };
    validateAttendanceReportPair(day, leaveCodes);
    return [day];
  });
}

export function monthsInRange(startDate: string, endDate: string): string[] {
  return [...new Set(enumerateDates(startDate, endDate).map((date) => date.slice(0, 7)))];
}
