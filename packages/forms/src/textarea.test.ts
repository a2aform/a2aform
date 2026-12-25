// Textarea (multi-line text) field type: accepted by definition validation and treated like text by
// the generic rules (length, pattern, format, compare, conditions). Fictional data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blankTemplate } from "./templates.ts";
import { validateDefinition } from "./validate.ts";
import { FIELD_TYPES } from "./model.ts";
import { buildManifest } from "./manifest.ts";
import type { FormDraft, RuleDefinition } from "./model.ts";

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function draftWith(rules: RuleDefinition[] = []): FormDraft {
  const d = blankTemplate("textarea-test");
  d.fields = [
    { key: "subject", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("主题", "Subject", "件名", "Asunto") },
    { key: "details", type: "textarea", required: true, webOnly: false, pasteAllowed: true, label: LL("详细说明", "Details", "詳細", "Detalles"), help: LL("可换行", "Line breaks allowed", "改行できます", "Se permiten saltos de línea") },
    { key: "count", type: "number", required: false, webOnly: false, label: { en: "Count" } },
  ];
  d.rules = rules;
  return d;
}
const codes = (d: FormDraft) => validateDefinition(d).map((i) => i.code);

test("textarea: the type is part of the field type list and passes definition validation", () => {
  assert.ok((FIELD_TYPES as readonly string[]).includes("textarea"));
  assert.deepEqual(codes(draftWith()), []);
  const bad = draftWith();
  (bad.fields[1] as { type: string }).type = "richtext";
  assert.ok(codes(bad).includes("FIELD_TYPE_INVALID"));
});

test("textarea: length, pattern and format rules accept textarea fields like text fields", () => {
  assert.deepEqual(codes(draftWith([
    { op: "length", keys: ["details"], minLength: 10, maxLength: 2000, code: "INVALID_LENGTH" },
    { op: "pattern", keys: ["details"], pattern: "[\\s\\S]+", code: "PATTERN_MISMATCH" },
    { op: "compare", keys: ["details", "subject"], compare: "neq", code: "FIELD_MISMATCH" },
    { op: "requiredWhen", keys: ["details"], when: { key: "subject", equals: "other" }, code: "CONDITIONALLY_REQUIRED" },
  ])), []);
  // fields that depend on a textarea compare its value as a string
  const dep = draftWith();
  dep.fields.push({ key: "extra", type: "text", required: false, webOnly: false, label: { en: "Extra" }, visibleWhen: { key: "details", equals: "show" } });
  assert.deepEqual(codes(dep), []);
  const depBad = draftWith();
  depBad.fields.push({ key: "extra", type: "text", required: false, webOnly: false, label: { en: "Extra" }, visibleWhen: { key: "details", equals: 3 } });
  assert.ok(codes(depBad).includes("VISIBLE_WHEN_TYPE_MISMATCH"));
  // unchanged: number fields still cannot carry a length rule
  assert.ok(codes(draftWith([{ op: "length", keys: ["count"], minLength: 1, code: "X_LEN" }])).includes("RULE_KEY_TYPE_MISMATCH"));
});

test("textarea: the manifest exposes type textarea with its localized label and help", () => {
  for (const [locale, label] of [["zh-CN", "详细说明"], ["en", "Details"], ["ja", "詳細"], ["es", "Detalles"]] as const) {
    const m = buildManifest(draftWith(), 1, locale);
    const f = m.fields.find((x) => x.key === "details")!;
    assert.equal(f.type, "textarea");
    assert.equal(f.label, label);
    assert.equal(f.pasteAllowed, true);
  }
});
