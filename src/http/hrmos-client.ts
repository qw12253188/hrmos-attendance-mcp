import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import makeFetchCookie from "fetch-cookie";
import { CookieJar } from "tough-cookie";
import { assertConfigured, type AppConfig, type FieldBinding } from "../config.js";
import { attendanceBreaks, formatDuration } from "../domain/plan.js";
import { matchesProject } from "../domain/readback.js";
import type {
  ApplicationInput,
  ApplicationRecord,
  AttendanceInput,
  DailyReportInput,
  DailyReportRow,
  DayInspection,
  ExistingDayRecord,
  MonthSnapshot,
} from "../domain/types.js";
import {
  describeForm,
  findFieldName,
  getFormValue,
  parseForm,
  serializeForm,
  setFormValue,
  setSelectByLabel,
  setTimeField,
  type ParsedForm,
} from "./rails-form.js";
import type { AuthStatus, HrmosGateway } from "./hrmos-gateway.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const FIELD_PATTERNS = {
  clockIn: {
    names: [/start.*time/i, /begin.*time/i, /clock.*in/i, /in.*time/i, /opening/i],
    labels: [/出勤/, /開始/, /始業/],
  },
  clockOut: {
    names: [/end.*time/i, /finish.*time/i, /clock.*out/i, /out.*time/i, /closing/i],
    labels: [/退勤/, /終了/, /終業/],
  },
  breakMinutes: {
    names: [/break/i, /rest/i, /recess/i],
    labels: [/休憩/],
  },
  breakStart: {
    names: [/break_1_start_at_str/i, /break.*start/i],
    labels: [/休憩1/, /休憩.*開始/],
  },
  breakEnd: {
    names: [/break_1_end_at_str/i, /break.*end/i],
    labels: [/休憩1/, /休憩.*終了/],
  },
  project: {
    names: [/project.*id/i, /project/i, /code/i],
    labels: [/プロジェクト/, /案件/, /コード/],
  },
  businessPartner: {
    names: [/business_partner_id/i, /partner.*id/i],
    labels: [/取引先/, /部門/],
  },
  content: {
    names: [/content/i, /detail/i, /description/i, /report/i, /task/i],
    labels: [/作業内容/, /内容/, /日報/, /備考/],
  },
  workMinutes: {
    names: [/work.*time/i, /minute/i, /duration/i, /man.*hour/i],
    labels: [/作業時間/, /工数/, /時間/],
  },
  applicationType: {
    names: [/application.*type/i, /work.*type/i, /category.*id/i, /pattern.*id/i],
    labels: [/申請区分/, /申請種類/, /勤務区分/, /届出区分/],
  },
  startDate: {
    names: [/start.*date/i, /from.*date/i, /target.*date/i, /application.*date/i],
    labels: [/開始日/, /対象日/, /申請日/, /日付/],
  },
  endDate: {
    names: [/end.*date/i, /to.*date/i],
    labels: [/終了日/, /最終日/],
  },
  reason: {
    names: [/reason/i, /purpose/i],
    labels: [/理由/, /事由/],
  },
  note: {
    names: [/note/i, /remark/i, /comment/i, /memo/i],
    labels: [/備考/, /コメント/, /メモ/],
  },
} as const;

function normalizeUrl(baseUrl: string, pathOrUrl: string): string {
  return new URL(pathOrUrl, baseUrl).toString();
}

function isLoginPage(url: string, html: string): boolean {
  return /\/login\/?$/.test(new URL(url).pathname) || /name=["']user\[password\]["']/.test(html);
}

function extractDate(text: string, month: string): string | undefined {
  const iso = text.match(/(20\d{2})[-/]([01]?\d)[-/]([0-3]?\d)/);
  if (iso) {
    return `${iso[1]}-${String(Number(iso[2])).padStart(2, "0")}-${String(Number(iso[3])).padStart(2, "0")}`;
  }
  const [year, monthNumber] = month.split("-");
  const monthDay = text.match(/(?:^|\D)([01]?\d)[/]([0-3]?\d)(?:\D|$)/);
  if (monthDay && Number(monthDay[1]) === Number(monthNumber)) {
    return `${year}-${String(Number(monthDay[1])).padStart(2, "0")}-${String(Number(monthDay[2])).padStart(2, "0")}`;
  }
  const japaneseDay = text.match(/(?:^|\D)([0-3]?\d)日/);
  if (japaneseDay) {
    return `${year}-${monthNumber}-${String(Number(japaneseDay[1])).padStart(2, "0")}`;
  }
  const weekdayDay = text.match(/(?:^|\s)([0-3]?\d)\s*[日月火水木金土](?:\s|$)/);
  if (weekdayDay) {
    return `${year}-${monthNumber}-${String(Number(weekdayDay[1])).padStart(2, "0")}`;
  }
  return undefined;
}

function rowContainer($: cheerio.CheerioAPI, element: cheerio.Cheerio<AnyNode>): cheerio.Cheerio<AnyNode> {
  const row = element.closest("tr, li, [data-date], .day, .daily-report, .work-row").first();
  return row.length ? row : element.parent();
}

export function parseRecordLinks(html: string, pageUrl: string, month: string): Map<string, ExistingDayRecord> {
  const $ = cheerio.load(html);
  const records = new Map<string, ExistingDayRecord>();

  $("a[href]").each((_, node) => {
    const link = $(node);
    const href = link.attr("href");
    if (!href || !/\/(works|daily_reports)\/(?:\d+(?:\/edit)?|new)/.test(href)) return;
    const container = rowContainer($, link);
    const rawText = container.text().replace(/\s+/g, " ").trim();
    const dateAttribute = container.attr("data-date") ?? link.attr("data-date") ?? "";
    const date = extractDate(`${dateAttribute} ${rawText}`, month);
    if (!date || !date.startsWith(month)) return;

    const previous = records.get(date) ?? {
      date,
      isHoliday: false,
      hasAttendance: false,
      hasDailyReport: false,
    };
    let url = normalizeUrl(pageUrl, href);
    const isWork = /\/works\//.test(href);
    if (!isWork && /\/daily_reports\/\d+(?:\?|$)/.test(href)) {
      const parsedUrl = new URL(url);
      parsedUrl.pathname += "/edit";
      url = parsedUrl.toString();
    }
    const cells = container.find("td");
    const segmentText = cells.eq(1).text().replace(/\s+/g, " ").trim();
    const clockInText = cells.eq(2).text().trim();
    const clockOutText = cells.eq(3).text().trim();
    const hasTime = (text: string) => /\d{1,2}:\d{2}/.test(text);
    const anyClock = isWork && [clockInText, clockOutText].some((text) => !/^(?:[-—–: ]*|未打刻)$/.test(text));
    const bothClocks = hasTime(clockInText) && hasTime(clockOutText);
    const isHoliday = /法定休日|所定休日|公休|祝日|休日/.test(segmentText || rawText);

    records.set(date, {
      ...previous,
      ...(isWork ? { workEditUrl: url } : { dailyReportEditUrl: url }),
      isHoliday: previous.isHoliday || isHoliday,
      ...(isHoliday ? { holidayReason: segmentText || rawText } : {}),
      hasAttendance: previous.hasAttendance || anyClock,
      partialAttendance: !!previous.partialAttendance || (anyClock && !bothClocks),
      hasDailyReport: previous.hasDailyReport || (!isWork && /日報参照|登録済|編集/.test(link.text())),
      rawText,
    });
  });

  return records;
}

function formatMinutes(minutes: number, format: string | undefined): string {
  if (format === "minutes") return String(minutes);
  if (format === "hoursDecimal") return String(Math.round((minutes / 60) * 100) / 100);
  return formatDuration(minutes);
}

function readDuration(value: string | undefined, format: string | undefined): string | undefined {
  if (!value || (format !== "minutes" && format !== "hoursDecimal")) return value;
  const minutes = Math.round(Number(value) * (format === "minutes" ? 1 : 60));
  return Number.isFinite(minutes) ? formatDuration(minutes) : value;
}

function secondBreakFields(form: ParsedForm): [string, string] | undefined {
  const fields: [string, string] = ["work[break_2_start_at_str]", "work[break_2_end_at_str]"];
  const present = fields.filter((name) => form.controls.some((control) => control.name === name));
  if (present.length === 1) throw new Error("第二段休息的表单字段不完整");
  return present.length ? fields : undefined;
}

function reportFieldForIndex(field: string, index: number): string {
  return field.replace(/(\[reports_attributes\])\[0\]/, `$1[${index}]`);
}

function reportIdForIndex(id: string, index: number): string {
  return id.replace(/(_reports_attributes_)0(_)/, `$1${index}$2`);
}

export function parseProjectOptionsFromJavascript(script: string): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = [];
  const pattern = /value="'\s*\+\s*'([^']+)'\s*\+\s*'">'\s*\+\s*'([^']+)'/g;
  for (const match of script.matchAll(pattern)) {
    const value = match[1];
    const label = match[2];
    if (value && label) options.push({ value, label });
  }
  return options;
}

function setDateBinding(form: ParsedForm, binding: FieldBinding | undefined, date: string, logicalName: string): void {
  if (typeof binding === "object" && binding.yearName && binding.monthName && binding.dayName) {
    const [year, month, day] = date.split("-");
    if (!year || !month || !day) throw new Error(`无效日期: ${date}`);
    setFormValue(form, binding.yearName, String(Number(year)));
    setFormValue(form, binding.monthName, String(Number(month)));
    setFormValue(form, binding.dayName, String(Number(day)));
    return;
  }
  const patterns = logicalName === "startDate" ? FIELD_PATTERNS.startDate : FIELD_PATTERNS.endDate;
  setFormValue(form, findFieldName(form, binding, patterns, logicalName), date);
}

export class HrmosWebClient implements HrmosGateway {
  private readonly fetcher: FetchLike;
  private authenticated = false;

  constructor(private readonly config: AppConfig, fetcher?: FetchLike) {
    if (fetcher) {
      this.fetcher = fetcher;
    } else {
      const session = makeFetchCookie(globalThis.fetch, new CookieJar()) as FetchLike;
      this.fetcher = (url, init) => {
        assertConfigured(config);
        const target = new URL(url);
        if (target.protocol !== "https:" || target.origin !== new URL(config.baseUrl).origin) {
          throw new Error("目标不是配置的 HRMOS HTTPS 站点，已停止");
        }
        return session(url, init);
      };
    }
  }

  private path(template: string, values: Record<string, string> = {}): string {
    const rendered = Object.entries(values).reduce(
      (value, [key, replacement]) => value.replaceAll(`{${key}}`, encodeURIComponent(replacement)),
      template,
    );
    return normalizeUrl(this.config.baseUrl, rendered);
  }

  private async fetchHtml(url: string, init?: RequestInit): Promise<{ html: string; url: string; response: Response }> {
    const response = await this.fetcher(url, {
      redirect: "follow",
      ...init,
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "hrmos-attendance-mcp/0.1",
        ...(init?.headers ?? {}),
      },
    });
    const html = await response.text();
    if (!response.ok) {
      throw new Error(`HRMOS HTTP ${response.status}: ${response.url || url}`);
    }
    return { html, url: response.url || url, response };
  }

  private async login(): Promise<void> {
    if (!this.config.credentials) {
      throw new Error("HRMOS 尚未登录，且没有配置账号密码。请创建 secrets/hrmos.local.json");
    }
    const loginUrl = this.path(this.config.contract.paths.login);
    const loginPage = await this.fetchHtml(loginUrl);
    const form = parseForm(loginPage.html, loginPage.url);
    setFormValue(form, "user[login_id]", this.config.credentials.loginId);
    setFormValue(form, "user[password]", this.config.credentials.password);
    const result = await this.fetchHtml(form.action, {
      method: form.method,
      body: serializeForm(form),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (isLoginPage(result.url, result.html)) {
      throw new Error("HRMOS 登录失败：请检查登录 ID、密码或验证码状态");
    }
    this.authenticated = true;
  }

  private async authenticatedHtml(url: string): Promise<{ html: string; url: string; response: Response }> {
    if (!this.authenticated && this.config.credentials) {
      await this.login();
    }
    let result = await this.fetchHtml(url);
    if (isLoginPage(result.url, result.html)) {
      await this.login();
      result = await this.fetchHtml(url);
    }
    if (isLoginPage(result.url, result.html)) throw new Error("HRMOS 登录后仍返回登录页");
    this.authenticated = true;
    return result;
  }

  async checkAuth(): Promise<AuthStatus> {
    const month = new Date().toISOString().slice(0, 7);
    const url = this.path(this.config.contract.paths.month, { month });
    try {
      if (!this.authenticated && this.config.credentials) {
        await this.login();
      }
      const result = await this.fetchHtml(url);
      if (isLoginPage(result.url, result.html)) {
        return {
          authenticated: false,
          baseUrl: this.config.baseUrl,
          loginRequired: true,
          detail: this.config.credentials ? "可使用已配置凭据登录" : "缺少运行时凭据",
        };
      }
      this.authenticated = true;
      return { authenticated: true, baseUrl: this.config.baseUrl, loginRequired: false, detail: "会话有效" };
    } catch (error) {
      return {
        authenticated: false,
        baseUrl: this.config.baseUrl,
        loginRequired: true,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async readMonth(month: string): Promise<MonthSnapshot> {
    const monthPage = await this.authenticatedHtml(this.path(this.config.contract.paths.month, { month }));
    const records = parseRecordLinks(monthPage.html, monthPage.url, month);

    return { month, records: [...records.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  }

  async inspectDates(month: string, dates: string[]): Promise<DayInspection[]> {
    const snapshot = await this.readMonth(month);
    const requested = new Set(dates);
    const results: DayInspection[] = [];

    for (const record of snapshot.records.filter((item) => requested.has(item.date))) {
      let attendance: DayInspection["attendance"] = null;
      let dailyReport: DayInspection["dailyReport"] = null;

      if (record.workEditUrl && record.hasAttendance) {
        const contract = this.config.contract.forms.work;
        const form = await this.loadForm(record.workEditUrl, contract.formSelector);
        const breakStart = getFormValue(form, findFieldName(form, contract.fields.breakStart, FIELD_PATTERNS.breakStart, "breakStart"));
        const breakEnd = getFormValue(form, findFieldName(form, contract.fields.breakEnd, FIELD_PATTERNS.breakEnd, "breakEnd"));
        const second = secondBreakFields(form);
        const breaks = [{ start: breakStart ?? "", end: breakEnd ?? "" }];
        if (second) {
          breaks.push({ start: getFormValue(form, second[0]) ?? "", end: getFormValue(form, second[1]) ?? "" });
        }
        attendance = {
          clockIn: getFormValue(form, findFieldName(form, contract.fields.clockIn, FIELD_PATTERNS.clockIn, "clockIn")),
          clockOut: getFormValue(form, findFieldName(form, contract.fields.clockOut, FIELD_PATTERNS.clockOut, "clockOut")),
          breakStart,
          breakEnd,
          breaks: breaks.filter(({ start, end }) => start || end),
          notes: contract.fields.notes
            ? getFormValue(form, findFieldName(form, contract.fields.notes, FIELD_PATTERNS.note, "notes"))
            : undefined,
        };
      }

      if (record.dailyReportEditUrl && record.hasDailyReport) {
        const contract = this.config.contract.forms.dailyReport;
        const form = await this.loadForm(record.dailyReportEditUrl, contract.formSelector);
        const projectField = findFieldName(form, contract.fields.project, FIELD_PATTERNS.project, "project");
        const contentField = findFieldName(form, contract.fields.content, FIELD_PATTERNS.content, "content");
        const timeField = findFieldName(form, contract.fields.workMinutes, FIELD_PATTERNS.workMinutes, "workMinutes");
        const format = typeof contract.fields.workMinutes === "object" ? contract.fields.workMinutes.format : undefined;
        const indices = [...new Set(form.controls.flatMap((control) => {
          const match = control.name.match(/reports_attributes\]\[(\d+)\]/);
          return match?.[1] ? [match[1]] : [];
        }))].sort((a, b) => Number(a) - Number(b));
        const dailyReports = indices.map((index) => {
          const indexedProjectField = projectField.replace("[0]", `[${index}]`);
          const indexedContentField = contentField.replace("[0]", `[${index}]`);
          const indexedTimeField = timeField.replace("[0]", `[${index}]`);
          const projectValue = getFormValue(form, indexedProjectField);
          const projectControl = form.controls.find((control) => control.name === indexedProjectField);
          return {
            index: Number(index),
            projectId: projectValue,
            projectLabel: projectControl?.options?.find((option) => option.value === projectValue)?.label,
            content: getFormValue(form, indexedContentField),
            workTime: readDuration(getFormValue(form, indexedTimeField), format),
          };
        }).filter((report) => report.projectId || report.content || !/^(?:0|0?0:00)?$/.test(report.workTime ?? ""));
        if (dailyReports[0]) {
          dailyReport = { ...dailyReports[0], rows: dailyReports };
        }
      }

      results.push({
        date: record.date,
        isHoliday: record.isHoliday,
        hasAttendance: record.hasAttendance,
        partialAttendance: record.partialAttendance ?? false,
        hasDailyReport: record.hasDailyReport,
        attendance,
        dailyReport,
      });
    }

    return results;
  }

  private async loadForm(targetUrl: string, selector?: string): Promise<ParsedForm> {
    const page = await this.authenticatedHtml(targetUrl);
    return parseForm(page.html, page.url, selector);
  }

  private async submitForm(form: ParsedForm): Promise<void> {
    const result = await this.fetchHtml(form.action, {
      method: form.method,
      body: serializeForm(form),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (isLoginPage(result.url, result.html)) {
      throw new Error("提交时登录失效，保存状态未知，请先核对记录");
    }
    const $ = cheerio.load(result.html);
    const errors = $(".field_with_errors, .alert-danger, .error, .errors")
      .map((_, node) => $(node).text().replace(/\s+/g, " ").trim())
      .get()
      .filter((message) => message && !/^(?:登録|更新|保存).*(?:完了しました|成功)/.test(message))
      .join(" ");
    if (errors) throw new Error(`HRMOS 表单校验失败: ${errors}`);
  }

  async writeAttendance(targetUrl: string, value: AttendanceInput, action: "create" | "overwrite" = "create"): Promise<void> {
    const contract = this.config.contract.forms.work;
    const form = await this.loadForm(targetUrl, contract.formSelector);
    if (action === "create") {
      for (const field of ["clockIn", "clockOut", "notes"] as const) {
        const binding = contract.fields[field];
        const names = typeof binding === "string" ? [binding] : [binding?.name, binding?.hourName, binding?.minuteName];
        if (names.some((name) => name && getFormValue(form, name)?.trim())) {
          throw new Error("勤怠表单已有时间或备注，已停止以免覆盖");
        }
      }
    }
    setTimeField(form, contract.fields.clockIn, FIELD_PATTERNS.clockIn, "clockIn", value.clockIn);
    setTimeField(form, contract.fields.clockOut, FIELD_PATTERNS.clockOut, "clockOut", value.clockOut);
    const breakStartField = findFieldName(
      form,
      contract.fields.breakStart,
      FIELD_PATTERNS.breakStart,
      "breakStart",
    );
    const breakEndField = findFieldName(form, contract.fields.breakEnd, FIELD_PATTERNS.breakEnd, "breakEnd");
    const breaks = attendanceBreaks(value);
    const second = secondBreakFields(form);
    if (breaks.length > 2 || (breaks[1] && !second)) throw new Error("表单不支持指定的休息段数");
    if (second) {
      if (second.some((name) => getFormValue(form, name)) && (action === "create" || !value.breaks)) {
        throw new Error("已有第二段休息，请核对并用 breaks 明确指定完整休息时段");
      }
      setFormValue(form, second[0], breaks[1]?.start ?? "");
      setFormValue(form, second[1], breaks[1]?.end ?? "");
    }
    setFormValue(form, breakStartField, breaks[0]?.start ?? "");
    setFormValue(form, breakEndField, breaks[0]?.end ?? "");
    if (value.notes !== undefined) {
      const notesField = findFieldName(form, contract.fields.notes, FIELD_PATTERNS.note, "notes");
      setFormValue(form, notesField, value.notes);
    }
    await this.submitForm(form);
  }

  async writeDailyReport(targetUrl: string, value: DailyReportInput, action: "create" | "overwrite" = "create"): Promise<void> {
    const contract = this.config.contract.forms.dailyReport;
    const form = await this.loadForm(targetUrl, contract.formSelector);
    if (action === "create" && form.entries.some(([name, field]) =>
      /reports_attributes\]\[\d+\]\[(project_id|service_name|result_time_str|notes)\]$/.test(name)
      && field.trim() && !(/result_time_str\]$/.test(name) && /^(?:0|0?0:00)$/.test(field)))) {
      throw new Error("日报表单已有内容，已停止以免覆盖");
    }
    const baseProjectField = findFieldName(form, contract.fields.project, FIELD_PATTERNS.project, "project");
    const basePartnerField = findFieldName(
      form,
      contract.fields.businessPartner,
      FIELD_PATTERNS.businessPartner,
      "businessPartner",
    );
    const baseContentField = findFieldName(form, contract.fields.content, FIELD_PATTERNS.content, "content");
    const baseTimeField = findFieldName(form, contract.fields.workMinutes, FIELD_PATTERNS.workMinutes, "workMinutes");
    setSelectByLabel(form, basePartnerField, this.config.dailyReportBusinessPartner);
    const partnerValue = getFormValue(form, basePartnerField);
    const partnerControl = form.controls.find((item) => item.name === basePartnerField);
    if (!partnerValue || !partnerControl?.id) {
      throw new Error("日报取引先字段缺少值或 DOM id，无法加载项目列表");
    }

    const rows: DailyReportRow[] = [value, ...(value.additionalRows ?? [])];
    const timeBinding = contract.fields.workMinutes;
    const timeFormat = typeof timeBinding === "object" ? timeBinding.format : undefined;

    for (const [index, row] of rows.entries()) {
      const partnerField = reportFieldForIndex(basePartnerField, index);
      const projectField = reportFieldForIndex(baseProjectField, index);
      const contentField = reportFieldForIndex(baseContentField, index);
      const timeField = reportFieldForIndex(baseTimeField, index);
      setFormValue(form, partnerField, partnerValue);

      const projectOption = form.controls
        .filter((control) => /reports_attributes.*project_id/.test(control.name))
        .flatMap((control) => control.options ?? [])
        .find((option) => matchesProject(option.label, row));
      let projectValue = projectOption?.value;
      if (!projectValue) {
        const projectsUrl = new URL(targetUrl);
        projectsUrl.pathname = projectsUrl.pathname.replace(/\/edit$/, "") + "/projects";
        projectsUrl.search = new URLSearchParams({
          bp_id: partnerValue,
          id_name: reportIdForIndex(partnerControl.id, index),
        }).toString();
        const ajax = await this.fetchHtml(projectsUrl.toString(), {
          headers: {
            Accept: "text/javascript, application/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
          },
        });
        projectValue = parseProjectOptionsFromJavascript(ajax.html)
          .find((option) => matchesProject(option.label, row))?.value;
      }
      if (!projectValue) throw new Error(`日报项目联动列表中没有找到: ${row.projectCode}`);
      setFormValue(form, projectField, projectValue);
      setFormValue(form, contentField, row.content);
      if (row.workMinutes === undefined) throw new Error(`日报第 ${index + 1} 行缺少工时`);
      setFormValue(form, timeField, formatMinutes(row.workMinutes, timeFormat));
      setFormValue(form, projectField.replace(/\[project_id\]$/, "[_destroy]"), "false");
    }

    const existingIndices = [...new Set(form.controls.flatMap((control) => {
      const match = control.name.match(/reports_attributes\]\[(\d+)\]/);
      return match?.[1] ? [Number(match[1])] : [];
    }))];
    for (const index of existingIndices.filter((item) => item >= rows.length)) {
      const projectField = reportFieldForIndex(baseProjectField, index);
      setFormValue(form, projectField.replace(/\[project_id\]$/, "[_destroy]"), "1");
    }

    await this.submitForm(form);
  }

  async readApplications(): Promise<ApplicationRecord[]> {
    const list = new URL(this.path(this.config.contract.paths.applicationNew));
    if (!list.pathname.endsWith("/new")) throw new Error("无法确定申请列表地址");
    list.pathname = list.pathname.slice(0, -4);
    const page = await this.authenticatedHtml(list.toString());
    const $ = cheerio.load(page.html);
    if (new URL(page.url).pathname !== list.pathname || !$("table").length) {
      throw new Error("无法确认申请列表，请先人工核对");
    }
    const rows: ApplicationRecord[] = [];
    $("tr").each((_, node) => {
      const row = $(node);
      const href = row.find('a[href*="/work_procedure/applications/"]').first().attr("href");
      const id = href?.match(/\/applications\/(\d+)(?:[/?#]|$)/)?.[1];
      if (!id) return;
      // The first timestamp is the submission time, not the requested date.
      const text = row.text().replace(/\s+/g, " ").trim()
        .replace(/^20\d{2}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*/, "");
      const dates = [...text.matchAll(/(20\d{2})[/-](\d{1,2})[/-](\d{1,2})/g)]
        .map(([, y, m, d]) => [y, m?.padStart(2, "0"), d?.padStart(2, "0")].join("-"));
      const startDate = dates[0];
      if (startDate) rows.push({ id, startDate, endDate: dates[1] ?? startDate, text });
    });
    return rows;
  }

  async submitApplication(date: string, value: ApplicationInput): Promise<void> {
    const contract = this.config.contract.forms.application;
    const targetUrl = this.path(this.config.contract.paths.applicationNew);
    const form = await this.loadForm(targetUrl, contract.formSelector);
    if (contract.fields.kind) {
      const kindField = typeof contract.fields.kind === "string"
        ? contract.fields.kind
        : contract.fields.kind.name;
      if (!kindField) throw new Error("application.kind 缺少字段名");
      setFormValue(form, kindField, "segment");
    }

    const typeField = findFieldName(
      form,
      contract.fields.applicationType,
      FIELD_PATTERNS.applicationType,
      "applicationType",
    );
    setSelectByLabel(form, typeField, value.applicationType);

    setDateBinding(form, contract.fields.startDate, date, "startDate");

    const endDateBinding = contract.fields.endDate;
    try {
      setDateBinding(form, endDateBinding, value.endDate ?? date, "endDate");
    } catch (error) {
      if (endDateBinding || value.endDate) throw error;
    }

    if (contract.fields.term) {
      const termField = typeof contract.fields.term === "string" ? contract.fields.term : contract.fields.term.name!;
      setFormValue(form, termField, value.endDate && value.endDate !== date ? "1" : "0");
    }

    if (value.reason) {
      const reasonField = findFieldName(form, contract.fields.reason, FIELD_PATTERNS.reason, "reason");
      setFormValue(form, reasonField, value.reason);
    }
    if (value.note) {
      const noteBinding = contract.fields.note ?? contract.fields.reason;
      const noteField = findFieldName(form, noteBinding, FIELD_PATTERNS.note, "note");
      const existing = form.entries.find(([name]) => name === noteField)?.[1] ?? "";
      setFormValue(form, noteField, [existing, value.note].filter(Boolean).join("\n"));
    }
    await this.submitForm(form);
  }

  async probe(month: string): Promise<object> {
    const snapshot = await this.readMonth(month);
    const work = snapshot.records.find((record) => record.workEditUrl)?.workEditUrl;
    const report = snapshot.records.find((record) => record.dailyReportEditUrl)?.dailyReportEditUrl;
    const applicationUrl = this.path(this.config.contract.paths.applicationNew);
    const applicationPage = await this.authenticatedHtml(applicationUrl);
    const applicationPageDom = cheerio.load(applicationPage.html);
    const applicationLinks = applicationPageDom('a[href*="work_procedure"], a[href*="application"]')
      .map((_, node) => ({
        label: applicationPageDom(node).text().replace(/\s+/g, " ").trim(),
        url: normalizeUrl(applicationPage.url, applicationPageDom(node).attr("href") ?? ""),
      }))
      .get();
    const applicationListUrl = applicationLinks.find((link) => /\/work_procedure\/applications$/.test(link.url))?.url;
    let applicationRows: object[] = [];
    let applicationListLinks: object[] = [];
    if (applicationListUrl) {
      const applicationListPage = await this.authenticatedHtml(applicationListUrl);
      const applicationListDom = cheerio.load(applicationListPage.html);
      applicationListLinks = applicationListDom("a[href]")
        .map((_, link) => ({
          label: applicationListDom(link).text().replace(/\s+/g, " ").trim(),
          url: normalizeUrl(applicationListPage.url, applicationListDom(link).attr("href") ?? ""),
        }))
        .get()
        .filter((link) => /work_procedure\/applications/.test(link.url));
      applicationRows = applicationListDom("tr")
        .map((_, node) => {
          const row = applicationListDom(node);
          return {
            text: row.text().replace(/\s+/g, " ").trim(),
            links: row.find("a[href]").map((__, link) => ({
              label: applicationListDom(link).text().replace(/\s+/g, " ").trim(),
              url: normalizeUrl(applicationListPage.url, applicationListDom(link).attr("href") ?? ""),
            })).get(),
          };
        })
        .get()
        .filter((row) => /20\d{2}[\/-]\d{1,2}[\/-]\d{1,2}/.test(row.text));
    }
    let dailyReportDependencies: object | null = null;
    let dailyReportProjectAjax: object | null = null;
    if (report) {
      const page = await this.authenticatedHtml(report);
      const $ = cheerio.load(page.html);
      dailyReportDependencies = {
        scripts: $("script[src]").map((_, node) => $(node).attr("src")).get(),
        matchingInlineScripts: $("script:not([src])").map((_, node) => $(node).text()).get()
          .filter((script) => /business_partner|project_id|daily_report|select2/i.test(script))
          .map((script) => script.replace(/\s+/g, " ").trim().slice(0, 4000)),
        dataUrls: $("[data-url], [data-source], [data-ajax-url]").map((_, node) => ({
          tag: node.tagName,
          id: $(node).attr("id"),
          dataUrl: $(node).attr("data-url") ?? $(node).attr("data-source") ?? $(node).attr("data-ajax-url"),
        })).get(),
      };

      const reportForm = parseForm(page.html, page.url, this.config.contract.forms.dailyReport.formSelector);
      const partnerControl = reportForm.controls.find((control) => /business_partner_id/.test(control.name));
      const partner = partnerControl?.options?.find((option) => option.label === this.config.dailyReportBusinessPartner);
      if (partnerControl?.id && partner) {
        const base = new URL(report);
        base.pathname = base.pathname.replace(/\/edit$/, "") + "/projects";
        base.search = new URLSearchParams({ bp_id: partner.value, id_name: partnerControl.id }).toString();
        const ajax = await this.fetchHtml(base.toString(), {
          headers: {
            Accept: "text/javascript, application/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
          },
        });
        dailyReportProjectAjax = {
          url: base.toString(),
          contentType: ajax.response.headers.get("content-type"),
          body: ajax.html.slice(0, 12000),
        };
      }
    }

    return {
      authenticated: this.authenticated,
      month,
      discoveredRecords: snapshot.records.length,
      records: snapshot.records,
      sampleRecord: snapshot.records[0],
      workForm: work ? describeForm(await this.loadForm(work, this.config.contract.forms.work.formSelector)) : null,
      dailyReportForm: report
        ? describeForm(await this.loadForm(report, this.config.contract.forms.dailyReport.formSelector))
        : null,
      dailyReportDependencies,
      dailyReportProjectAjax,
      applicationLinks,
      applicationListLinks,
      applicationRows,
      applicationForm: describeForm(
        parseForm(applicationPage.html, applicationPage.url, this.config.contract.forms.application.formSelector),
      ),
    };
  }
}
