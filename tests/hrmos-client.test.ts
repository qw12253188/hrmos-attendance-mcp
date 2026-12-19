import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { loadConfig, type AppConfig } from "../src/config.js";
import {
  HrmosWebClient,
  parseProjectOptionsFromJavascript,
  type FetchLike,
} from "../src/http/hrmos-client.js";

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function response(body: string, url: string, status = 200): Response {
  const result = new Response(body, { status, headers: { "Content-Type": "text/html" } });
  Object.defineProperty(result, "url", { value: url });
  return result;
}

async function testConfig(): Promise<AppConfig> {
  const base = await loadConfig({ HRMOS_LOGIN_PATH: "/demo-company/login", HRMOS_DEFAULT_BUSINESS_PARTNER: "DEMO_サンプル部" }, "tests/fixtures");
  return { ...base, credentials: { loginId: "employee", password: "secret" } };
}

describe("HrmosWebClient HTTP contract", () => {
  it("logs in through the Rails form and reads the month", async () => {
    let loggedIn = false;
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const monthHtml = await fixture("month.html");
    const loginHtml = `
      <form action="/demo-company/login" method="post">
        <input name="authenticity_token" value="csrf-login">
        <input name="user[login_id]">
        <input name="user[password]" type="password">
      </form>`;
    const fetcher: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body instanceof URLSearchParams ? init.body.toString() : undefined;
      calls.push({ url, method, ...(body ? { body } : {}) });

      if (method === "POST" && url.endsWith("/demo-company/login")) {
        loggedIn = true;
        return response("<html>ok</html>", "https://p.ieyasu.co/works");
      }
      if (url.endsWith("/demo-company/login")) {
        return response(loginHtml, url);
      }
      if (!loggedIn) {
        return response(loginHtml, "https://p.ieyasu.co/demo-company/login");
      }
      return response(monthHtml, url);
    };

    const client = new HrmosWebClient(await testConfig(), fetcher);
    const snapshot = await client.readMonth("2026-08");

    expect(snapshot.records).toHaveLength(3);
    const loginCall = calls.find((call) => call.method === "POST");
    expect(loginCall?.body).toContain("user%5Blogin_id%5D=employee");
    expect(loginCall?.body).toContain("user%5Bpassword%5D=secret");
    expect(loginCall?.body).toContain("authenticity_token=csrf-login");
  });

  it("submits attendance with the actual HRMOS field names", async () => {
    const formHtml = await fixture("work-edit.html");
    let submitted = "";
    const fetcher: FetchLike = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        submitted = init?.body instanceof URLSearchParams ? init.body.toString() : "";
        return response("<html><div class=notice>ok</div></html>", String(input));
      }
      return response(formHtml, String(input));
    };

    const client = new HrmosWebClient(await testConfig(), fetcher);
    await client.writeAttendance("https://p.ieyasu.co/works/451/edit?d=2026-08", {
      clockIn: "09:00",
      clockOut: "19:00",
      breakStart: "12:00",
      breakMinutes: 60,
    });

    const body = new URLSearchParams(submitted);
    expect(body.get("work[start_at_str]")).toBe("09:00");
    expect(body.get("work[end_at_str]")).toBe("19:00");
    expect(body.get("work[break_1_start_at_str]")).toBe("12:00");
    expect(body.get("work[break_1_end_at_str]")).toBe("13:00");
    expect(body.get("_method")).toBe("patch");
  });

  it("clears break fields when the attendance has no break", async () => {
    const formHtml = await fixture("work-edit.html");
    let submitted = "";
    const fetcher: FetchLike = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        submitted = init?.body instanceof URLSearchParams ? init.body.toString() : "";
        return response("<html><div class=notice>ok</div></html>", String(input));
      }
      return response(formHtml, String(input));
    };

    const client = new HrmosWebClient(await testConfig(), fetcher);
    await client.writeAttendance("https://p.ieyasu.co/works/451/edit?d=2026-08", {
      clockIn: "12:45",
      clockOut: "18:30",
      breakStart: "12:00",
      breakMinutes: 0,
    });

    const body = new URLSearchParams(submitted);
    expect(body.get("work[break_1_start_at_str]")).toBe("");
    expect(body.get("work[break_1_end_at_str]")).toBe("");
  });

  it("loads the dependent project list before submitting a blank daily report", async () => {
    const formHtml = await fixture("daily-report-blank.html");
    const projectJavascript = `
      $(project_select).append('<option value="' + '71' + '">' + 'DEMO-LEAVE 計画年休' + '</option>');
      $(project_select).append('<option value="' + '72' + '">' + 'DEMO001 社内作業' + '</option>');
    `;
    let submitted = "";
    let projectsUrl = "";
    const fetcher: FetchLike = async (input, init) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "POST") {
        submitted = init?.body instanceof URLSearchParams ? init.body.toString() : "";
        return response("<html><div class=notice>ok</div></html>", url);
      }
      if (url.includes("/projects?")) {
        projectsUrl = url;
        return response(projectJavascript, url);
      }
      return response(formHtml, url);
    };

    expect(parseProjectOptionsFromJavascript(projectJavascript)).toEqual([
      { value: "71", label: "DEMO-LEAVE 計画年休" },
      { value: "72", label: "DEMO001 社内作業" },
    ]);

    const client = new HrmosWebClient(await testConfig(), fetcher);
    await client.writeDailyReport("https://p.ieyasu.co/daily_reports/524/edit", {
      projectCode: "DEMO-LEAVE",
      projectName: "計画年休",
      content: "有休",
      workMinutes: 480,
    });

    const body = new URLSearchParams(submitted);
    expect(projectsUrl).toContain("bp_id=2");
    expect(projectsUrl).toContain("id_name=daily_report_reports_attributes_0_business_partner_id");
    expect(body.get("daily_report[reports_attributes][0][business_partner_id]")).toBe("2");
    expect(body.get("daily_report[reports_attributes][0][project_id]")).toBe("71");
    expect(body.get("daily_report[reports_attributes][0][service_name]")).toBe("有休");
    expect(body.get("daily_report[reports_attributes][0][result_time_str]")).toBe("08:00");
  });

  it("accepts HRMOS application completion even when its flash uses the error class", async () => {
    const formHtml = await fixture("application-new.html");
    const fetcher: FetchLike = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        return response('<html><div class="error">登録が完了しました。</div></html>', String(input));
      }
      return response(formHtml, String(input));
    };

    const client = new HrmosWebClient(await testConfig(), fetcher);
    await expect(client.submitApplication("2026-08-24", {
      applicationType: "夏季休暇",
      endDate: "2026-08-28",
      reason: "夏休1/5〜5/5",
    })).resolves.toBeUndefined();
  });

  it("submits worked time and approved leave as separate daily-report rows", async () => {
    const formHtml = await fixture("daily-report-blank.html");
    const projectJavascript = `
      $(project_select).append('<option value="' + '71' + '">' + 'DEMO-LEAVE 計画年休' + '</option>');
      $(project_select).append('<option value="' + '72' + '">' + 'DEMO001 社内作業' + '</option>');
    `;
    const projectRequests: string[] = [];
    let submitted = "";
    const fetcher: FetchLike = async (input, init) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "POST") {
        submitted = init?.body instanceof URLSearchParams ? init.body.toString() : "";
        return response("<html><div class=notice>ok</div></html>", url);
      }
      if (url.includes("/projects?")) {
        projectRequests.push(url);
        return response(projectJavascript, url);
      }
      return response(formHtml, url);
    };

    const client = new HrmosWebClient(await testConfig(), fetcher);
    await client.writeDailyReport("https://p.ieyasu.co/daily_reports/518/edit", {
      projectCode: "DEMO001",
      projectName: "社内作業",
      content: "テスト業務",
      workMinutes: 300,
      additionalRows: [{
        projectCode: "DEMO-LEAVE",
        projectName: "計画年休",
        content: "休暇サンプル",
        workMinutes: 180,
      }],
    });

    const body = new URLSearchParams(submitted);
    expect(projectRequests.some((url) => url.includes("id_name=daily_report_reports_attributes_0_business_partner_id")))
      .toBe(true);
    expect(projectRequests.some((url) => url.includes("id_name=daily_report_reports_attributes_1_business_partner_id")))
      .toBe(true);
    expect(body.get("daily_report[reports_attributes][0][project_id]")).toBe("72");
    expect(body.get("daily_report[reports_attributes][0][service_name]")).toBe("テスト業務");
    expect(body.get("daily_report[reports_attributes][0][result_time_str]")).toBe("05:00");
    expect(body.get("daily_report[reports_attributes][1][business_partner_id]")).toBe("2");
    expect(body.get("daily_report[reports_attributes][1][project_id]")).toBe("71");
    expect(body.get("daily_report[reports_attributes][1][service_name]")).toBe("休暇サンプル");
    expect(body.get("daily_report[reports_attributes][1][result_time_str]")).toBe("03:00");
  });
});
