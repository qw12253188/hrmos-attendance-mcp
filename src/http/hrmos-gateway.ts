import type {
  ApplicationInput,
  ApplicationRecord,
  AttendanceInput,
  DailyReportInput,
  DayInspection,
  MonthSnapshot,
} from "../domain/types.js";

export interface AuthStatus {
  authenticated: boolean;
  baseUrl: string;
  loginRequired: boolean;
  detail: string;
}

export interface HrmosGateway {
  checkAuth(): Promise<AuthStatus>;
  readMonth(month: string): Promise<MonthSnapshot>;
  inspectDates(month: string, dates: string[]): Promise<DayInspection[]>;
  readApplications(): Promise<ApplicationRecord[]>;
  writeAttendance(targetUrl: string, value: AttendanceInput, action?: "create" | "overwrite"): Promise<void>;
  writeDailyReport(targetUrl: string, value: DailyReportInput, action?: "create" | "overwrite"): Promise<void>;
  submitApplication(date: string, value: ApplicationInput): Promise<void>;
  probe(month: string): Promise<object>;
}
