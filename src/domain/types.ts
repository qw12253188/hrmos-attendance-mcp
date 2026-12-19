import { z } from "zod";

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须为 YYYY-MM-DD")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "日期无效");

export const YearMonthSchema = z.string().regex(/^\d{4}-\d{2}$/, "月份必须为 YYYY-MM");
export const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "时间必须为 HH:mm");

const BreakSchema = z.object({ start: TimeSchema, end: TimeSchema }).strict();

export const AttendanceInputSchema = z.object({
  clockIn: TimeSchema,
  clockOut: TimeSchema,
  breakMinutes: z.number().int().min(0).max(360).default(60),
  breakStart: TimeSchema.default("12:00"),
  breaks: z.array(BreakSchema).max(2).optional()
    .describe("按时间顺序列出全部休息，最多两段；空数组表示无休息。不要与 breakStart/breakMinutes 同传。"),
  notes: z.string().optional(),
});

export const DailyReportRowSchema = z.object({
  projectCode: z.string().min(1),
  projectName: z.string().min(1).optional(),
  content: z.string().min(1),
  workMinutes: z.number().int().min(1).max(24 * 60).optional(),
});

export const DailyReportInputSchema = DailyReportRowSchema.extend({
  additionalRows: z.array(DailyReportRowSchema).optional(),
});

export const ApplicationInputSchema = z.object({
  applicationType: z.string().min(1),
  endDate: IsoDateSchema.optional(),
  reason: z.string().optional(),
  note: z.string().optional(),
});

// Partial plans inherit configured defaults, not the schema's noon break.
const AttendancePatchSchema = AttendanceInputSchema.omit({ breakMinutes: true, breakStart: true })
  .extend({ breakMinutes: z.number().int().min(0).max(360), breakStart: TimeSchema })
  .partial().strict()
  .refine((value) => !value.breaks || (value.breakStart === undefined && value.breakMinutes === undefined), {
    message: "breaks 不能和 breakStart/breakMinutes 混用",
  });
const AttendanceOverrideSchema = z.union([z.literal(false), AttendancePatchSchema]);
const DailyReportOverrideSchema = z.union([z.literal(false), DailyReportInputSchema.partial()]);

export const DayOverrideSchema = z.object({
  date: IsoDateSchema,
  skip: z.boolean().default(false),
  attendance: AttendanceOverrideSchema.optional(),
  dailyReport: DailyReportOverrideSchema.optional(),
  applications: z.array(ApplicationInputSchema).optional(),
});

export const WorkPlanInputSchema = z
  .object({
    startDate: IsoDateSchema,
    endDate: IsoDateSchema,
    attendance: AttendanceOverrideSchema.default({}),
    dailyReport: z.union([z.literal(false), DailyReportInputSchema.partial()]).default({}),
    overrides: z.array(DayOverrideSchema).default([]),
    excludeDates: z.array(IsoDateSchema).default([]),
    weekdaysOnly: z.boolean().default(true),
    allowFuture: z.boolean().default(false),
    conflictPolicy: z.enum(["skip", "error", "overwrite"]).default("skip"),
    dryRun: z.boolean().default(true).describe("默认仅预演。用户明确要求写入且已核对计划时才设为 false。"),
  })
  .refine((value) => value.startDate <= value.endDate, {
    message: "startDate 不能晚于 endDate",
    path: ["endDate"],
  });

export type AttendanceInput = z.infer<typeof AttendanceInputSchema>;
export type BreakInterval = z.infer<typeof BreakSchema>;
export type DailyReportRow = z.infer<typeof DailyReportRowSchema>;
export type DailyReportInput = z.infer<typeof DailyReportInputSchema>;
export type ApplicationInput = z.infer<typeof ApplicationInputSchema>;
export type DayOverride = z.infer<typeof DayOverrideSchema>;
export type WorkPlanInput = z.infer<typeof WorkPlanInputSchema>;

export interface DefaultWorkSettings {
  attendance: AttendanceInput;
  dailyReport: DailyReportInput;
  leaveProjectCodes?: string[];
}

export interface ExpandedDayPlan {
  date: string;
  attendance?: AttendanceInput;
  dailyReport?: DailyReportInput;
  applications: ApplicationInput[];
}

export interface ExistingDayRecord {
  date: string;
  isHoliday: boolean;
  holidayReason?: string;
  workEditUrl?: string;
  dailyReportEditUrl?: string;
  hasAttendance: boolean;
  partialAttendance?: boolean;
  hasDailyReport: boolean;
  rawText?: string;
}

export interface MonthSnapshot {
  month: string;
  records: ExistingDayRecord[];
}

export interface ReportReadback {
  index: number;
  projectId: string | undefined;
  projectLabel: string | undefined;
  content: string | undefined;
  workTime: string | undefined;
}

export interface DayInspection {
  date: string;
  isHoliday: boolean;
  hasAttendance: boolean;
  partialAttendance: boolean;
  hasDailyReport: boolean;
  attendance: {
    clockIn: string | undefined;
    clockOut: string | undefined;
    breakStart: string | undefined;
    breakEnd: string | undefined;
    breaks: BreakInterval[];
    notes: string | undefined;
  } | null;
  dailyReport: (ReportReadback & { rows: ReportReadback[] }) | null;
}

export interface ApplicationRecord {
  id: string;
  startDate: string;
  endDate: string;
  text: string;
}

export type PlannedOperation =
  | {
      kind: "attendance";
      date: string;
      value: AttendanceInput;
      targetUrl: string;
      action: "create" | "overwrite";
    }
  | {
      kind: "dailyReport";
      date: string;
      value: DailyReportInput;
      targetUrl: string;
      action: "create" | "overwrite";
    }
  | {
      kind: "application";
      date: string;
      value: ApplicationInput;
      targetUrl: string;
      action: "create";
    };

export interface SkippedOperation {
  date: string;
  kind: PlannedOperation["kind"] | "day";
  reason: string;
}

export interface ApplyPlanResult {
  dryRun: boolean;
  planned: PlannedOperation[];
  completed: PlannedOperation[];
  skipped: SkippedOperation[];
  errors: Array<{ operation: PlannedOperation; message: string }>;
}
