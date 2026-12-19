import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  getFormValue,
  parseForm,
  serializeForm,
  setFormValue,
  setSelectByLabel,
} from "../src/http/rails-form.js";

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("Rails form adapter", () => {
  it("preserves CSRF and method override while changing fields", async () => {
    const form = parseForm(await fixture("work-edit.html"), "https://p.ieyasu.co/works/451/edit", "#work_form");
    setFormValue(form, "work[start_at_str]", "09:00");
    setFormValue(form, "work[end_at_str]", "18:00");
    const body = serializeForm(form);

    expect(form.action).toBe("https://p.ieyasu.co/works/451");
    expect(body.get("authenticity_token")).toBe("csrf-token");
    expect(body.get("_method")).toBe("patch");
    expect(body.get("work[start_at_str]")).toBe("09:00");
    expect(body.has("commit")).toBe(false);
  });

  it("selects the real daily-report project by visible project code", async () => {
    const form = parseForm(
      await fixture("daily-report-edit.html"),
      "https://p.ieyasu.co/daily_reports/527/edit",
    );
    const field = "daily_report[reports_attributes][0][project_id]";
    setSelectByLabel(form, field, "DEMO001");
    expect(getFormValue(form, field)).toBe("72");
  });
});
