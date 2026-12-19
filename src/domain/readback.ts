import { attendanceBreaks, formatDuration } from "./plan.js";
import type {
  ApplicationInput, ApplicationRecord, AttendanceInput, DailyReportInput, DailyReportRow, DayInspection,
} from "./types.js";

const compact = (s: string) => s.replace(/\s+/g, " ").trim();
const time = (s: string | undefined) => s?.trim().replace(/^(\d):/, "0$1:");

export function matchesProject(label: string | undefined, row: DailyReportRow): boolean {
  if (!label) return false;
  const [code, ...name] = compact(label).split(" ");
  return code === row.projectCode.trim() && (!row.projectName || name.join(" ") === compact(row.projectName));
}

function mismatch(date: string, field: string): never {
  throw new Error(`${date} 回读不一致：${field}。可能已部分保存，已停止，请先核对，勿直接重试。`);
}

export function verifyDay(
  date: string,
  actual: DayInspection | undefined,
  attendance: AttendanceInput | undefined,
  report: DailyReportInput | undefined,
): void {
  if (!actual || actual.date !== date || actual.isHoliday) mismatch(date, "日期或勤務状态");
  if (attendance) {
    const saved = actual.attendance;
    if (!actual.hasAttendance || actual.partialAttendance || !saved) mismatch(date, "勤怠未保存或不完整");
    if (time(saved.clockIn) !== attendance.clockIn) mismatch(date, "上班时间");
    if (time(saved.clockOut) !== attendance.clockOut) mismatch(date, "下班时间");
    const breaks = attendanceBreaks(attendance);
    if (saved.breaks.length !== breaks.length) mismatch(date, "休息段数");
    breaks.forEach((interval, i) => {
      const got = saved.breaks[i];
      if (time(got?.start) !== interval.start || time(got?.end) !== interval.end) {
        mismatch(date, `第 ${i + 1} 段休息`);
      }
    });
    if (attendance.notes !== undefined && saved.notes !== attendance.notes) mismatch(date, "勤怠备注");
  }
  if (report) {
    const rows = actual.dailyReport?.rows;
    const expected = [report, ...(report.additionalRows ?? [])];
    if (!actual.hasDailyReport || !rows || rows.length !== expected.length) mismatch(date, "日报行数");
    expected.forEach((row, i) => {
      const got = rows[i];
      if (!got?.projectId || !matchesProject(got.projectLabel, row)) mismatch(date, `日报第 ${i + 1} 行项目`);
      if (got.content?.replace(/\r\n/g, "\n") !== row.content.replace(/\r\n/g, "\n")) {
        mismatch(date, `日报第 ${i + 1} 行内容`);
      }
      if (row.workMinutes === undefined || time(got.workTime) !== formatDuration(row.workMinutes)) {
        mismatch(date, `日报第 ${i + 1} 行工时`);
      }
    });
  }
}

export function matchesApplication(record: ApplicationRecord, date: string, value: ApplicationInput): boolean {
  return record.startDate === date && record.endDate === (value.endDate ?? date)
    && compact(record.text).includes(compact(value.applicationType));
}
