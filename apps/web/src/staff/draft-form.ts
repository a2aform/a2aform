// A2A Form · G05 · 将后台编辑表单提交的字段还原为 FormDraft。表单文字仅作为数据保存。
import { LOCALES, isLocale, type FieldDefinition, type FieldType, type FormDraft, type LocalizedText, type RuleDefinition, type RuleOp } from "../../../../packages/forms/src/model.ts";

function localized(fd: URLSearchParams, name: string): LocalizedText {
  const out: LocalizedText = {};
  for (const l of LOCALES) {
    const v = fd.get(name + "." + l);
    if (v !== null && v.trim() !== "") out[l] = v.trim();
  }
  return out;
}

function parseEquals(raw: string, target: FieldDefinition | undefined): string | number | boolean {
  if (target?.type === "boolean") return raw === "true";
  if (target?.type === "number" && raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

export function draftFromForm(fd: URLSearchParams, current: FormDraft): FormDraft {
  const d: FormDraft = structuredClone(current);
  const vis = fd.get("visibility");
  if (vis === "public" || vis === "private") d.visibility = vis;
  const dl = fd.get("defaultLanguage");
  if (isLocale(dl)) d.defaultLanguage = dl;
  const rd = fd.get("retentionDays");
  if (rd !== null) {
    if (rd.trim() === "") delete d.retentionDays;
    else d.retentionDays = Number(rd);
  }
  d.allowedApplicants = (fd.get("allowedApplicants") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  d.title = localized(fd, "title");
  d.recipient = localized(fd, "recipient");
  d.purpose = localized(fd, "purpose");
  const contact = localized(fd, "contact");
  if (Object.keys(contact).length) d.contact = contact;
  else delete d.contact;
  d.allowManualReview = fd.get("allowManualReview") === "on";
  d.reviewGroup = {
    defaultReviewerId: (fd.get("defaultReviewerId") ?? "").trim() || null,
    specialistId: (fd.get("specialistId") ?? "").trim() || null,
  };

  const fields: FieldDefinition[] = [];
  current.fields.forEach((orig, i) => {
    const p = "field." + i + ".";
    if (fd.get(p + "key") === null) { fields.push(orig); return; }
    if (fd.get(p + "remove") === "on") return;
    const type = (fd.get(p + "type") ?? orig.type) as FieldType;
    const f: FieldDefinition = {
      key: (fd.get(p + "key") ?? orig.key).trim(),
      type,
      required: fd.get(p + "required") === "on",
      webOnly: fd.get(p + "webOnly") === "on",
      pasteAllowed: fd.get(p + "pasteAllowed") === "on",
      label: localized(fd, p + "label"),
    };
    const help = localized(fd, p + "help");
    if (Object.keys(help).length) f.help = help;
    if (type === "attachment") {
      f.maxBytes = Number(fd.get(p + "maxBytes") ?? orig.maxBytes ?? 10485760);
      f.acceptedMediaTypes = (fd.get(p + "media") ?? (orig.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"]).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
      f.pasteAllowed = false;
    }
    if (type === "select") {
      const raw = fd.get(p + "options");
      try { f.options = raw ? JSON.parse(raw) : orig.options ?? []; } catch { f.options = []; }
    }
    const vwKey = (fd.get(p + "vwkey") ?? "").trim();
    if (vwKey) f.visibleWhen = { key: vwKey, equals: (fd.get(p + "vweq") ?? "").trim() };
    fields.push(f);
  });
  const newKey = (fd.get("new.key") ?? "").trim();
  if (newKey) {
    const type = (fd.get("new.type") ?? "text") as FieldType;
    const f: FieldDefinition = { key: newKey, type, required: false, webOnly: false, pasteAllowed: false, label: {} };
    if (type === "attachment") { f.maxBytes = 10485760; f.acceptedMediaTypes = ["application/pdf", "image/jpeg", "image/png"]; }
    if (type === "select") f.options = [];
    fields.push(f);
  }
  // 解析 visibleWhen 常量类型
  for (const f of fields) {
    if (f.visibleWhen && typeof f.visibleWhen.equals === "string") {
      f.visibleWhen.equals = parseEquals(f.visibleWhen.equals, fields.find((x) => x.key === f.visibleWhen!.key));
    }
  }
  d.fields = fields;

  const rules: RuleDefinition[] = [];
  current.rules.forEach((orig, i) => {
    if (fd.get("rule." + i + ".remove") === "on") return;
    rules.push(orig);
  });
  const op = fd.get("newRule.op");
  if (op) {
    const r: RuleDefinition = { op: op as RuleOp, keys: (fd.get("newRule.keys") ?? "").split(",").map((s) => s.trim()).filter(Boolean), code: (fd.get("newRule.code") ?? "").trim() };
    const acc = (fd.get("newRule.accepts") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (acc.length) r.accepts = acc as RuleDefinition["accepts"];
    const fmt = (fd.get("newRule.format") ?? "").trim();
    if (fmt) r.format = fmt as RuleDefinition["format"];
    for (const k of ["minLength", "maxLength", "min", "max"] as const) {
      const raw = (fd.get("newRule." + k) ?? "").trim();
      if (raw !== "" && Number.isFinite(Number(raw))) r[k] = Number(raw);
    }
    const pattern = fd.get("newRule.pattern") ?? "";
    if (pattern.trim() !== "") r.pattern = pattern.trim();
    const cmp = (fd.get("newRule.compare") ?? "").trim();
    if (cmp) r.compare = cmp as RuleDefinition["compare"];
    const whenKey = (fd.get("newRule.whenKey") ?? "").trim();
    if (whenKey) {
      const raw = (fd.get("newRule.whenEquals") ?? "").trim();
      const target = fields.find((x) => x.key === whenKey);
      r.when = { key: whenKey, equals: parseEquals(raw, target) };
    }
    rules.push(r);
  }
  d.rules = rules;
  if (fd.has("manualReviewFieldKey")) {
    const mk = (fd.get("manualReviewFieldKey") ?? "").trim();
    if (mk) d.manualReviewFieldKey = mk;
    else delete d.manualReviewFieldKey;
  }
  return d;
}
