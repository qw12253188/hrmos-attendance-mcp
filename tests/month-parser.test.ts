import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseRecordLinks } from "../src/http/hrmos-client.js";

describe("HRMOS month parser", () => {
  it.each([["09:00", ""], ["", "17:30"], ["9:00 <small>9:02</small>", "--:--"]])(
    "treats a single punch (%s / %s) as existing but partial",
    (start, end) => {
      const html = '<table><tr data-date="2026-08-03"><td><a href="/works/1/edit">編集</a></td>'
        + '<td>出勤</td><td>' + start + '</td><td>' + end + '</td>'
        + '<td><a href="/daily_reports/2">日報へ</a></td></tr></table>';
      const record = parseRecordLinks(html, "https://example.invalid", "2026-08").get("2026-08-03");
      expect(record).toMatchObject({ hasAttendance: true, partialAttendance: true, hasDailyReport: false });
    },
  );
  it("detects holiday, existing records, and edit targets from the real page shape", async () => {
    const html = await readFile(new URL("./fixtures/month.html", import.meta.url), "utf8");
    const records = parseRecordLinks(html, "https://p.ieyasu.co/works/2026-08", "2026-08");

    expect(records.get("2026-08-01")).toMatchObject({ isHoliday: true, hasAttendance: false });
    expect(records.get("2026-08-03")).toMatchObject({ hasAttendance: true, hasDailyReport: true });
    expect(records.get("2026-08-10")).toMatchObject({ hasAttendance: false, hasDailyReport: false });
    expect(records.get("2026-08-10")?.dailyReportEditUrl).toBe(
      "https://p.ieyasu.co/daily_reports/524/edit",
    );
  });
});
