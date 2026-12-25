// Repeated group field definitions: validation, manifest generation, and four-locale translations. Fictional data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blankTemplate } from "./templates.ts";
import { validateDefinition } from "./validate.ts";
import { FIELD_TYPES, GROUP_CHILD_FIELD_TYPES } from "./model.ts";
import { buildManifest } from "./manifest.ts";
import { checkTranslations } from "./translations.ts";
import type { FormDraft } from "./model.ts";

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function groupDraft(): FormDraft {
  const d = blankTemplate("expense-claim");
  d.title = LL("费用报销", "Expense claim", "経費精算", "Reembolso de gastos");
  d.recipient = LL("财务部", "Finance", "経理部", "Finanzas");
  d.purpose = LL("报销明细", "Claim expenses", "経費申請", "Solicitar reembolso");
  d.fields = [
    { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人", "Applicant", "申請者", "Solicitante") },
    {
      key: "expenses",
      type: "group",
      required: true,
      webOnly: false,
      minItems: 1,
      maxItems: 3,
      label: LL("费用明细", "Expense lines", "経費明細", "Líneas de gasto"),
      help: LL("按条目填写", "Add one line per expense", "項目ごとに記入", "Agrega una línea por gasto"),
      fields: [
        { key: "title", type: "text", required: true, webOnly: false, label: LL("项目", "Item", "項目", "Concepto") },
        { key: "notes", type: "textarea", required: false, webOnly: false, label: LL("说明", "Notes", "備考", "Notas") },
        { key: "amount", type: "number", required: true, webOnly: false, label: LL("金额", "Amount", "金額", "Importe") },
        { key: "spentOn", type: "date", required: true, webOnly: false, label: LL("日期", "Date", "日付", "Fecha") },
        { key: "reimbursable", type: "boolean", required: false, webOnly: false, label: LL("可报销", "Reimbursable", "精算対象", "Reembolsable") },
        {
          key: "category",
          type: "select",
          required: true,
          webOnly: false,
          label: LL("类别", "Category", "区分", "Categoría"),
          options: [
            { value: "travel", label: LL("差旅", "Travel", "出張", "Viaje") },
            { value: "meals", label: LL("餐饮", "Meals", "飲食", "Comidas") },
          ],
        },
      ],
    },
  ];
  d.rules = [];
  return d;
}

const codes = (d: FormDraft) => validateDefinition(d).map((i) => i.code);

test("repeated groups: valid group with all six simple child types passes validation", () => {
  assert.ok((FIELD_TYPES as readonly string[]).includes("group"));
  assert.deepEqual([...GROUP_CHILD_FIELD_TYPES], ["text", "date", "number", "boolean", "select", "textarea", "attachment"]);
  assert.deepEqual(codes(groupDraft()), []);
});

test("repeated groups: rejects empty fields, nested groups, unknown child types, and bad min/max", () => {
  const empty = groupDraft();
  empty.fields[1]!.fields = [];
  assert.ok(codes(empty).includes("GROUP_FIELDS_EMPTY"));

  const nested = groupDraft();
  nested.fields[1]!.fields!.push({ key: "sub", type: "group", required: false, webOnly: false, label: { en: "Sub" }, fields: [{ key: "x", type: "text", required: false, webOnly: false, label: { en: "X" } }] });
  assert.ok(codes(nested).includes("GROUP_NESTED_NOT_SUPPORTED"));

  const unknownType = groupDraft();
  unknownType.fields[1]!.fields!.push({ key: "weird", type: "unknown" as never, required: false, webOnly: false, label: { en: "Weird" } });
  assert.ok(codes(unknownType).includes("GROUP_CHILD_TYPE_INVALID"));

  const badRange = groupDraft();
  badRange.fields[1]!.minItems = 4;
  badRange.fields[1]!.maxItems = 2;
  assert.ok(codes(badRange).includes("GROUP_MAX_ITEMS_INVALID"));

  const reqZero = groupDraft();
  reqZero.fields[1]!.required = true;
  reqZero.fields[1]!.minItems = 0;
  assert.ok(codes(reqZero).includes("GROUP_MIN_ITEMS_INVALID"));

  const nonGroup = groupDraft();
  nonGroup.fields[0]!.minItems = 1;
  assert.ok(codes(nonGroup).includes("NON_GROUP_PROPS"));
});

test("repeated groups: buildManifest localizes child fields and exposes minItems/maxItems", () => {
  for (const [locale, gLabel, cLabel, optLabel] of [
    ["zh-CN", "费用明细", "类别", "差旅"],
    ["en", "Expense lines", "Category", "Travel"],
    ["ja", "経費明細", "区分", "出張"],
    ["es", "Líneas de gasto", "Categoría", "Viaje"],
  ] as const) {
    const m = buildManifest(groupDraft(), 1, locale);
    const g = m.fields.find((f) => f.key === "expenses")!;
    assert.equal(g.type, "group");
    assert.equal(g.label, gLabel);
    assert.equal(g.minItems, 1);
    assert.equal(g.maxItems, 3);
    assert.equal(g.pasteAllowed, false);
    assert.equal(g.fields?.length, 6);
    const cat = g.fields!.find((c) => c.key === "category")!;
    assert.equal(cat.label, cLabel);
    assert.equal(cat.options?.[0]?.label, optLabel);
  }
});

test("repeated groups: checkTranslations flags missing child field labels and options", () => {
  const d = groupDraft();
  assert.ok(checkTranslations(d).every((r) => r.publishable));

  delete d.fields[1]!.fields![0]!.label.ja;
  delete d.fields[1]!.fields![5]!.options![0]!.label.es;
  const reports = checkTranslations(d);
  const ja = reports.find((r) => r.locale === "ja")!;
  const es = reports.find((r) => r.locale === "es")!;
  assert.equal(ja.publishable, false);
  assert.ok(ja.missingCritical.includes("fields.expenses.fields.title.label"));
  assert.equal(es.publishable, false);
  assert.ok(es.missingCritical.includes("fields.expenses.fields.category.options.travel"));
});

test("repeated groups (slice 5): allows attachment child with valid media types and maxBytes", () => {
  const d = groupDraft();
  d.fields[1]!.fields!.push({
    key: "receipt",
    type: "attachment",
    required: true,
    webOnly: false,
    label: LL("收据", "Receipt", "領収書", "Recibo"),
    acceptedMediaTypes: ["application/pdf", "image/jpeg"],
    maxBytes: 2 * 1024 * 1024,
  });
  assert.deepEqual(codes(d), []);
  assert.ok(checkTranslations(d).every((r) => r.publishable));

  const m = buildManifest(d, 1, "en");
  const g = m.fields.find((f) => f.key === "expenses")!;
  const rec = g.fields!.find((c) => c.key === "receipt")!;
  assert.equal(rec.type, "attachment");
  assert.equal(rec.maxBytes, 2 * 1024 * 1024);
  assert.deepEqual(rec.acceptedMediaTypes, ["application/pdf", "image/jpeg"]);
  assert.equal(rec.pasteAllowed, false);

  const badMedia = groupDraft();
  badMedia.fields[1]!.fields!.push({
    key: "receipt",
    type: "attachment",
    required: false,
    webOnly: false,
    label: LL("收据", "Receipt", "領収書", "Recibo"),
    acceptedMediaTypes: ["text/plain"],
    maxBytes: 1024,
  });
  assert.ok(codes(badMedia).includes("ATTACHMENT_MEDIA_TYPES_INVALID"));

  const badSize = groupDraft();
  badSize.fields[1]!.fields!.push({
    key: "receipt",
    type: "attachment",
    required: false,
    webOnly: false,
    label: LL("收据", "Receipt", "領収書", "Recibo"),
    acceptedMediaTypes: ["application/pdf"],
    maxBytes: 0,
  });
  assert.ok(codes(badSize).includes("ATTACHMENT_MAX_BYTES_INVALID"));
});
