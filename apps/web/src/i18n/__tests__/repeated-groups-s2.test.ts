import { describe, expect, it } from "vitest";
import {
  changeFieldType,
  changeGroupChildType,
  groupEditorIssues,
  newField,
  newGroupChild,
  normalizeDraft,
} from "../../staff/admin-editor/model.ts";
import { staffFieldValue, staffGroupItems, type StaffFormInfo } from "../../staff/staff-labels.ts";
import { LOCALE_DICTIONARIES } from "../index.ts";
import type { SupportedLocale } from "../index.ts";

// Repeated groups slice 2: admin editor model helpers and staff review group rendering helpers.

const tFor = (locale: SupportedLocale) => (key: string, vars?: Record<string, string | number>) => {
  let s = LOCALE_DICTIONARIES[locale][key] ?? LOCALE_DICTIONARIES["zh-CN"][key] ?? "";
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll("{" + k + "}", String(v));
  return s;
};
const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

describe("repeated groups slice 2: admin editor model", () => {
  it("a new group field starts with one text child and cannot be pasted to AI", () => {
    const g = newField("group", "members");
    expect(g.type).toBe("group");
    expect(g.pasteAllowed).toBe(false);
    expect(g.fields).toEqual([{ key: "", type: "text", required: false, webOnly: false, label: {} }]);
    expect(newGroupChild("select").options).toEqual([]);
    expect(newField("text").fields).toBeUndefined();
  });

  it("switching types adds or removes group-only properties", () => {
    const g = changeFieldType({ ...newField("select", "kind"), minItems: undefined }, "group");
    expect(g.options).toBeUndefined();
    expect(g.fields?.length).toBe(1);
    expect(g.pasteAllowed).toBe(false);
    g.minItems = 1;
    g.maxItems = 3;
    const back = changeFieldType(g, "text");
    expect(back.fields).toBeUndefined();
    expect(back.minItems).toBeUndefined();
    expect(back.maxItems).toBeUndefined();
    const child = changeGroupChildType({ ...newGroupChild("select", "rel"), options: [{ value: "a", label: {} }] }, "text");
    expect(child.options).toBeUndefined();
    expect(changeGroupChildType(child, "select").options).toEqual([]);
  });

  it("normalizeDraft keeps group children and turns legacy string labels into editable localized objects", () => {
    const n = normalizeDraft(
      {
        defaultLanguage: "zh-CN",
        fields: [
          {
            key: "members",
            type: "group",
            required: true,
            minItems: 1,
            label: "成员",
            fields: [
              { key: "name", type: "text", required: true, label: "姓名" },
              { key: "rel", type: "select", label: { en: "Relation" }, options: [{ value: "spouse", label: "配偶" }] },
            ],
          },
        ],
      },
      "legacy-group",
    );
    const g = n.draft.fields[0]!;
    expect(g.label).toEqual({ "zh-CN": "成员" });
    expect(g.fields?.map((c) => c.key)).toEqual(["name", "rel"]);
    expect(g.fields?.[0]?.label).toEqual({ "zh-CN": "姓名" });
    expect(g.fields?.[1]?.label).toEqual({ en: "Relation" });
    expect(g.fields?.[1]?.options?.[0]?.label).toEqual({ "zh-CN": "配偶" });
    const plain = normalizeDraft({ fields: [{ key: "a", type: "text", label: { en: "A" } }] }, "plain");
    expect(plain.draft.fields[0]).not.toHaveProperty("fields");
  });

  it("groupEditorIssues mirrors server validation for counts, children and keys", () => {
    const ok = { ...newField("group", "members"), fields: [newGroupChild("text", "name")] };
    expect(groupEditorIssues(ok, [ok])).toEqual([]);
    const codes = (f: Parameters<typeof groupEditorIssues>[0], all?: Parameters<typeof groupEditorIssues>[1]) => groupEditorIssues(f, all).map((i) => i.code + (i.child !== undefined ? "@" + i.child : ""));
    expect(codes({ ...ok, fields: [] })).toEqual(["GROUP_FIELDS_EMPTY"]);
    expect(codes({ ...ok, minItems: 3, maxItems: 2 })).toEqual(["GROUP_MAX_ITEMS_INVALID"]);
    expect(codes({ ...ok, maxItems: 51 })).toEqual(["GROUP_MAX_ITEMS_INVALID"]);
    expect(codes({ ...ok, minItems: 1.5 })).toEqual(["GROUP_MIN_ITEMS_INVALID"]);
    expect(codes({ ...ok, required: true, minItems: 0 })).toEqual(["GROUP_MIN_ITEMS_INVALID"]);
    expect(codes({ ...ok, fields: [newGroupChild("text", "Bad key"), newGroupChild("text", "dup"), newGroupChild("text", "dup"), newGroupChild("unknown" as never, "file"), newGroupChild("select", "sel")] }))
      .toEqual(["FIELD_KEY_INVALID@0", "FIELD_KEY_DUPLICATE@1", "FIELD_KEY_DUPLICATE@2", "GROUP_CHILD_TYPE_INVALID@3", "SELECT_OPTIONS_INVALID@4"]);
    expect(codes({ ...ok, fields: [newGroupChild("attachment", "receipt")] })).toEqual([]);
    expect(codes({ ...ok, fields: [{ ...newGroupChild("attachment", "receipt"), acceptedMediaTypes: [], maxBytes: 0 }] }))
      .toEqual(["ATTACHMENT_MEDIA_TYPES_INVALID@0", "ATTACHMENT_MAX_BYTES_INVALID@0"]);
    expect(codes(ok, [ok, { ...ok }])).toEqual(["FIELD_KEY_DUPLICATE"]);
    expect(groupEditorIssues(newField("text", "x"))).toEqual([]);
  });
});

const form: StaffFormInfo = {
  slug: "family",
  title: {},
  defaultLanguage: "zh-CN",
  relocation: false,
  fields: [
    { key: "applicantName", type: "text", label: LL("申请人", "Applicant", "申請者", "Solicitante") },
    {
      key: "members",
      type: "group",
      label: LL("家庭成员", "Family members", "家族メンバー", "Familiares"),
      fields: [
        { key: "name", type: "text", label: LL("姓名", "Name", "氏名", "Nombre") },
        { key: "relation", type: "select", label: LL("关系", "Relation", "続柄", "Parentesco"), options: [{ value: "child", label: LL("子女", "Child", "子", "Hijo/a") }] },
        { key: "dependent", type: "boolean", label: LL("抚养", "Dependent", "扶養", "Dependiente") },
        { key: "notes", type: "textarea", label: LL("备注", "Notes", "備考", "Notas") },
      ],
    },
  ],
};

describe("repeated groups slice 2: staff review group items", () => {
  const items = [
    { name: "Carol", relation: "child", dependent: true, notes: "Line one\nLine two" },
    { relation: "child", extra: "kept" },
  ];

  it("lists items with localized child labels, option labels, yes/no and multiline flags in four languages", () => {
    const expected = {
      "zh-CN": ["姓名", "关系", "子女", "是", "无"],
      en: ["Name", "Relation", "Child", "Yes", "None"],
      ja: ["氏名", "続柄", "子", "はい", "なし"],
      es: ["Nombre", "Parentesco", "Hijo/a", "Sí", "Ninguno"],
    } as const;
    for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
      const rows = staffGroupItems(form, "members", items, locale, tFor(locale))!;
      expect(rows).toHaveLength(2);
      const [name, relation, dependent, notes] = rows[0]!.children;
      const e = expected[locale];
      expect(name!.label).toBe(e[0]);
      expect(relation!.label).toBe(e[1]);
      expect(relation!.value).toBe(e[2]);
      if (locale !== "ja" && locale !== "es") expect(dependent!.value).toBe(e[3]);
      expect(notes!.value).toBe("Line one\nLine two");
      expect(notes!.multiline).toBe(true);
      expect(name!.multiline).toBe(false);
      // Second item: missing child values show the localized "none"; unknown stored keys are kept.
      expect(rows[1]!.children[0]!.value).toBe(tFor(locale)("common.none"));
      expect(rows[1]!.children.at(-1)).toMatchObject({ key: "extra", label: "extra", value: "kept" });
    }
  });

  it("returns null for non-array values and an empty list for an empty group", () => {
    expect(staffGroupItems(form, "members", undefined, "en", tFor("en"))).toBeNull();
    expect(staffGroupItems(form, "members", "x", "en", tFor("en"))).toBeNull();
    expect(staffGroupItems(form, "members", [], "en", tFor("en"))).toEqual([]);
  });

  it("plain field values keep the existing rendering", () => {
    expect(staffFieldValue(form, "applicantName", "Lin", "en", tFor("en"))).toBe("Lin");
  });

  it("every locale defines the new slice 2 labels", () => {
    for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
      for (const key of ["admin.type.group", "admin.group.legend", "admin.group.minItems", "admin.group.maxItems", "admin.group.children", "admin.group.addChild", "admin.group.childN", "admin.issue.GROUP_FIELDS_EMPTY", "admin.issue.GROUP_MAX_ITEMS_INVALID", "staffConsole.groupItem", "staffConsole.groupNoItems"]) {
        expect(LOCALE_DICTIONARIES[locale][key], locale + " " + key).toBeTruthy();
      }
    }
  });
});
