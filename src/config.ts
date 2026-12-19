import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AttendanceInputSchema, type DefaultWorkSettings } from "./domain/types.js";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const sampleLogin = "/example-company/login";

const FieldBindingSchema = z.union([
  z.string(),
  z.object({
    name: z.string().optional(),
    hourName: z.string().optional(),
    minuteName: z.string().optional(),
    yearName: z.string().optional(),
    monthName: z.string().optional(),
    dayName: z.string().optional(),
    selectByLabel: z.boolean().optional(),
    format: z.enum(["text", "hhmm", "minutes", "hoursDecimal"]).optional(),
  }),
]);

export type FieldBinding = z.infer<typeof FieldBindingSchema>;

const FormContractSchema = z.object({
  formSelector: z.string().optional(),
  fields: z.record(z.string(), FieldBindingSchema).default({}),
});

const defaultPaths = {
  login: sampleLogin,
  month: "/works/{month}",
  dailyReports: "/daily_reports",
  applicationNew: "/work_procedure/applications/new",
};

const defaultWorkForm = {
  formSelector: "#work_form",
  fields: {
    clockIn: "work[start_at_str]",
    clockOut: "work[end_at_str]",
    breakStart: "work[break_1_start_at_str]",
    breakEnd: "work[break_1_end_at_str]",
    notes: "work[notes]",
  },
};

const defaultDailyReportForm = {
  fields: {
    businessPartner: { name: "daily_report[reports_attributes][0][business_partner_id]", selectByLabel: true },
    project: { name: "daily_report[reports_attributes][0][project_id]", selectByLabel: true },
    content: "daily_report[reports_attributes][0][service_name]",
    workMinutes: { name: "daily_report[reports_attributes][0][result_time_str]", format: "hhmm" as const },
    notes: "daily_report[reports_attributes][0][notes]",
  },
};

const defaultApplicationForm = {
  formSelector: "#upload_form",
  fields: {
    kind: "work_procedure[kind]",
    applicationType: { name: "work_procedure[segment_id]", selectByLabel: true },
    startDate: {
      yearName: "work_procedure[date(1i)]",
      monthName: "work_procedure[date(2i)]",
      dayName: "work_procedure[date(3i)]",
    },
    endDate: {
      yearName: "work_procedure[end_date(1i)]",
      monthName: "work_procedure[end_date(2i)]",
      dayName: "work_procedure[end_date(3i)]",
    },
    term: "work_procedure[term]",
    reason: "work_procedure[notes]",
  },
};

const defaultForms = {
  work: defaultWorkForm,
  dailyReport: defaultDailyReportForm,
  application: defaultApplicationForm,
};

const HrmosContractSchema = z.object({
  paths: z.object({
    login: z.string().default(sampleLogin),
    month: z.string().default("/works/{month}"),
    dailyReports: z.string().default("/daily_reports"),
    applicationNew: z.string().default("/work_procedure/applications/new"),
  }).default(defaultPaths),
  forms: z.object({
    work: FormContractSchema.default(defaultWorkForm),
    dailyReport: FormContractSchema.default(defaultDailyReportForm),
    application: FormContractSchema.default(defaultApplicationForm),
  }).default(defaultForms),
}).default({ paths: defaultPaths, forms: defaultForms });

export type HrmosContract = z.infer<typeof HrmosContractSchema>;

const CredentialsSchema = z.object({
  loginId: z.string().min(1),
  password: z.string().min(1),
});

export interface AppConfig {
  baseUrl: string;
  credentials?: { loginId: string; password: string };
  contract: HrmosContract;
  defaults: DefaultWorkSettings;
  dailyReportBusinessPartner: string;
}

export function assertConfigured(config: AppConfig): void {
  const { projectCode, content } = config.defaults.dailyReport;
  if (!config.credentials || config.contract.paths.login === sampleLogin) {
    throw new Error("请先配置个人凭据和公司登录路径");
  }
  if (!config.dailyReportBusinessPartner.trim() || !projectCode.trim() || !content.trim()
    || config.dailyReportBusinessPartner === "DEMO_サンプル部" || projectCode === "DEMO001"
    || content === "作業内容の例" || config.defaults.leaveProjectCodes?.includes("DEMO-LEAVE")) {
    throw new Error("请将本地配置中的部门、项目、日报内容和休假代码改为实际值；不用休假时填空数组");
  }
}

const ProfileSchema = z.object({
  loginPath: z.string().optional(),
  clockIn: z.string().optional(),
  clockOut: z.string().optional(),
  breakStart: z.string().optional(),
  breakMinutes: z.number().optional(),
  businessPartner: z.string().optional(),
  projectCode: z.string().optional(),
  projectName: z.string().optional(),
  content: z.string().optional(),
  leaveProjectCodes: z.array(z.string().min(1)).optional(),
}).strict();

async function optionalJson(path: string): Promise<unknown> {
  try {
    const content = await readFile(resolve(path), "utf8");
    return JSON.parse(content.replace(/^\uFEFF/, "")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (error instanceof SyntaxError) throw new Error("本地配置 JSON 格式错误，请检查 " + path);
    throw error;
  }
}

export async function loadConfig(env: NodeJS.ProcessEnv = process.env, root = projectRoot): Promise<AppConfig> {
  const local = (file: string) => resolve(root, file);
  const raw = env.HRMOS_LOGIN_ID || env.HRMOS_PASSWORD
    ? { loginId: env.HRMOS_LOGIN_ID, password: env.HRMOS_PASSWORD }
    : await optionalJson(env.HRMOS_CREDENTIALS_FILE ?? local("secrets/hrmos.local.json"));
  const parsed = CredentialsSchema.safeParse(raw);
  if (raw !== undefined && !parsed.success) throw new Error("请在本机填写完整的 HRMOS 登录信息");
  const credentials = parsed.data;
  const profile = ProfileSchema.parse(await optionalJson(env.HRMOS_PROFILE_FILE ?? local("config/hrmos-profile.local.json")) ?? {});
  const contract = HrmosContractSchema.parse(await optionalJson(env.HRMOS_CONTRACT_FILE ?? local("config/hrmos-contract.local.json")) ?? {});
  contract.paths.login = env.HRMOS_LOGIN_PATH ?? profile.loginPath ?? contract.paths.login;
  if (!/^\/[\w-]+\/login\/?$/.test(contract.paths.login)) throw new Error("loginPath 应为 /公司标识/login");
  if (credentials && contract.paths.login === sampleLogin) throw new Error("请配置公司登录路径，请勿使用示例值");
  const attendance = AttendanceInputSchema.parse({
    clockIn: env.HRMOS_DEFAULT_START ?? profile.clockIn ?? "09:00",
    clockOut: env.HRMOS_DEFAULT_END ?? profile.clockOut ?? "18:00",
    breakMinutes: Number(env.HRMOS_DEFAULT_BREAK_MINUTES ?? profile.breakMinutes ?? 60),
    breakStart: env.HRMOS_DEFAULT_BREAK_START ?? profile.breakStart ?? "12:00",
  });
  const projectName = env.HRMOS_DEFAULT_PROJECT_NAME ?? profile.projectName;

  return {
    baseUrl: env.HRMOS_BASE_URL ?? "https://p.ieyasu.co",
    ...(credentials ? { credentials } : {}),
    contract,
    dailyReportBusinessPartner: env.HRMOS_DEFAULT_BUSINESS_PARTNER ?? profile.businessPartner ?? "",
    defaults: {
      attendance,
      leaveProjectCodes: env.HRMOS_LEAVE_PROJECT_CODES?.split(",").map((code) => code.trim()).filter(Boolean)
        ?? profile.leaveProjectCodes ?? [],
      dailyReport: {
        projectCode: env.HRMOS_DEFAULT_PROJECT_CODE ?? profile.projectCode ?? "",
        ...(projectName ? { projectName } : {}),
        content: env.HRMOS_DEFAULT_DAILY_REPORT ?? profile.content ?? "",
      },
    },
  };
}
