import * as cheerio from "cheerio";
import type { Cheerio } from "cheerio";
import type { AnyNode } from "domhandler";
import type { FieldBinding } from "../config.js";

export interface FormControl {
  name: string;
  id?: string;
  tag: string;
  type: string;
  label: string;
  options?: Array<{ value: string; label: string; selected: boolean }>;
}

export interface ParsedForm {
  action: string;
  method: string;
  entries: Array<[string, string]>;
  controls: FormControl[];
}

function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function labelFor(
  $: cheerio.CheerioAPI,
  element: Cheerio<AnyNode>,
  id: string | undefined,
): string {
  const explicit = id ? $(`label[for="${cssEscape(id)}"]`).first().text() : "";
  const wrapped = element.closest("label").text();
  const row = element.closest("tr, .form-group, .field, .row").first().text();
  return compactText(explicit || wrapped || row);
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

export function parseForm(html: string, pageUrl: string, selector?: string): ParsedForm {
  const $ = cheerio.load(html);
  let form = selector ? $(selector).first() : $("form").filter((_, item) => {
    const method = ($(item).attr("method") ?? "get").toLowerCase();
    return method !== "get" || $(item).find('input[type="password"]').length > 0;
  }).first();
  if (!form.length) form = $("form").first();
  if (!form.length) throw new Error(`页面没有找到可提交表单: ${pageUrl}`);

  const entries: Array<[string, string]> = [];
  const controls: FormControl[] = [];

  form.find("input, textarea, select").each((_, node) => {
    const element = $(node);
    const name = element.attr("name");
    if (!name || element.is(":disabled")) return;
    const tag = node.tagName.toLowerCase();
    const type = (element.attr("type") ?? tag).toLowerCase();
    const id = element.attr("id");
    const label = labelFor($, element, id);
    const control: FormControl = {
      name,
      ...(id ? { id } : {}),
      tag,
      type,
      label,
    };

    if (tag === "select") {
      const options = element.find("option").map((__, optionNode) => {
        const option = $(optionNode);
        return {
          value: option.attr("value") ?? "",
          label: compactText(option.text()),
          selected: option.is(":selected"),
        };
      }).get();
      control.options = options;
      for (const option of options.filter((item) => item.selected)) {
        entries.push([name, option.value]);
      }
    } else if (type === "checkbox" || type === "radio") {
      if (element.is(":checked")) entries.push([name, element.attr("value") ?? "1"]);
    } else if (type !== "submit" && type !== "button" && type !== "file") {
      entries.push([name, element.attr("value") ?? element.text()]);
    }
    controls.push(control);
  });

  const rawAction = form.attr("action") || pageUrl;
  return {
    action: new URL(rawAction, pageUrl).toString(),
    method: (form.attr("method") ?? "post").toUpperCase(),
    entries,
    controls,
  };
}

export function setFormValue(form: ParsedForm, name: string, value: string): void {
  form.entries = form.entries.filter(([entryName]) => entryName !== name);
  form.entries.push([name, value]);
}

export function getFormValue(form: ParsedForm, name: string): string | undefined {
  return form.entries.find(([entryName]) => entryName === name)?.[1];
}

export function serializeForm(form: ParsedForm): URLSearchParams {
  return new URLSearchParams(form.entries);
}

function scoreControl(
  control: FormControl,
  namePatterns: readonly RegExp[],
  labelPatterns: readonly RegExp[],
): number {
  let score = 0;
  for (const pattern of namePatterns) {
    if (pattern.test(control.name)) score = Math.max(score, 20);
  }
  for (const pattern of labelPatterns) {
    if (pattern.test(control.label)) score = Math.max(score, 10);
  }
  return score;
}

export function findFieldName(
  form: ParsedForm,
  binding: FieldBinding | undefined,
  patterns: { names: readonly RegExp[]; labels: readonly RegExp[] },
  logicalName: string,
): string {
  const configured = typeof binding === "string" ? binding : binding?.name;
  if (configured) {
    if (!form.controls.some((control) => control.name === configured)) {
      throw new Error(`字段 ${logicalName} 配置为 ${configured}，但表单中不存在`);
    }
    return configured;
  }

  const ranked = form.controls
    .map((control) => ({ control, score: scoreControl(control, patterns.names, patterns.labels) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best) {
    throw new Error(`无法自动识别字段 ${logicalName}。请运行 npm run probe 生成表单字段清单`);
  }
  return best.control.name;
}

export function setTimeField(
  form: ParsedForm,
  binding: FieldBinding | undefined,
  patterns: { names: readonly RegExp[]; labels: readonly RegExp[] },
  logicalName: string,
  time: string,
): void {
  if (typeof binding === "object" && binding.hourName && binding.minuteName) {
    const [hour, minute] = time.split(":");
    if (hour === undefined || minute === undefined) throw new Error(`无效时间: ${time}`);
    setFormValue(form, binding.hourName, hour);
    setFormValue(form, binding.minuteName, minute);
    return;
  }
  setFormValue(form, findFieldName(form, binding, patterns, logicalName), time);
}

export function setSelectByLabel(form: ParsedForm, name: string, query: string): void {
  const control = form.controls.find((item) => item.name === name);
  if (!control?.options) {
    setFormValue(form, name, query);
    return;
  }
  const exact = control.options.find((option) => option.label === query);
  const partial = control.options.find((option) => option.label.includes(query));
  const match = exact ?? partial;
  if (!match) throw new Error(`下拉字段 ${name} 中没有找到选项: ${query}`);
  setFormValue(form, name, match.value);
}

export function describeForm(form: ParsedForm): object {
  return {
    action: form.action,
    method: form.method,
    controls: form.controls.map((control) => ({
      name: control.name,
      tag: control.tag,
      type: control.type,
      label: control.label,
      options: control.options?.map((option) => ({ value: option.value, label: option.label })),
    })),
  };
}
