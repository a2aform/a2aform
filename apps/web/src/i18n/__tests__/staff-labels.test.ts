import { describe, expect, it } from "vitest";
import {
  staffCorrectionStateLabel,
  staffDateTime,
  staffFieldLabel,
  staffFieldValue,
  staffFormTitle,
  staffStatusLabel,
  withLangQuery,
  type StaffFormInfo,
} from "../../staff/staff-labels.ts";
import { LOCALE_DICTIONARIES } from "../index.ts";
import type { SupportedLocale } from "../index.ts";

const tFor = (locale: SupportedLocale) => (key: string, vars?: Record<string, string | number>) => {
  let s = LOCALE_DICTIONARIES[locale][key] ?? LOCALE_DICTIONARIES["zh-CN"][key] ?? "";
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll("{" + k + "}", String(v));
  return s;
};
const hasKeyFor = (locale: SupportedLocale) => (key: string) => Boolean(LOCALE_DICTIONARIES[locale][key]);

const loan: StaffFormInfo = {
  slug: "loan",
  title: { "zh-CN": "设备借用申请", en: "Equipment loan request", ja: "備品貸出申請", es: "Solicitud de préstamo de equipo" },
  defaultLanguage: "zh-CN",
  relocation: false,
  fields: [
    { key: "borrowerName", type: "text", label: { "zh-CN": "借用人姓名", en: "Borrower name", ja: "借用者氏名", es: "Nombre del prestatario" } },
    {
      key: "equipmentType",
      type: "select",
      label: { "zh-CN": "设备类型", en: "Equipment type" },
      options: [
        { value: "camera", label: { "zh-CN": "相机", en: "Camera", ja: "カメラ", es: "Cámara" } },
        { value: "projector", label: { "zh-CN": "投影仪" } },
      ],
    },
    { key: "agreeTerms", type: "boolean", label: { en: "I agree to the loan terms" } },
    { key: "loanProof", type: "attachment", label: {} },
  ],
};

describe("staff console labels", () => {
  it("uses the localized field label and falls back to the default language, then the key", () => {
    expect(staffFieldLabel(loan, "borrowerName", "ja")).toBe("借用者氏名");
    expect(staffFieldLabel(loan, "equipmentType", "ja")).toBe("设备类型");
    expect(staffFieldLabel(loan, "agreeTerms", "es")).toBe("I agree to the loan terms");
    expect(staffFieldLabel(loan, "loanProof", "en")).toBe("loanProof");
    expect(staffFieldLabel(loan, "unknownKey", "en")).toBe("unknownKey");
    expect(staffFieldLabel(undefined, "borrowerName", "en")).toBe("borrowerName");
    expect(staffFormTitle(loan, "es", "loan")).toBe("Solicitud de préstamo de equipo");
  });

  it("shows option labels and yes/no in the UI language", () => {
    expect(staffFieldValue(loan, "equipmentType", "camera", "ja", tFor("ja"))).toBe("カメラ");
    expect(staffFieldValue(loan, "equipmentType", "camera", "es", tFor("es"))).toBe("Cámara");
    expect(staffFieldValue(loan, "equipmentType", "projector", "en", tFor("en"))).toBe("投影仪");
    expect(staffFieldValue(loan, "equipmentType", "other", "en", tFor("en"))).toBe("other");
    expect(staffFieldValue(loan, "agreeTerms", true, "zh-CN", tFor("zh-CN"))).toBe("是");
    expect(staffFieldValue(loan, "agreeTerms", false, "ja", tFor("ja"))).toBe("いいえ");
    expect(staffFieldValue(loan, "agreeTerms", true, "es", tFor("es"))).toBe("Sí");
    expect(staffFieldValue(loan, "borrowerName", "", "en", tFor("en"))).toBe("None");
    expect(staffFieldValue(loan, "borrowerName", "林夏", "en", tFor("en"))).toBe("林夏");
  });

  it("localizes statuses, using generic accepted wording for non-relocation forms", () => {
    expect(staffStatusLabel("SUBMITTED", loan, tFor("zh-CN"), hasKeyFor("zh-CN"))).toBe("已收到，等待核对");
    expect(staffStatusLabel("NEEDS_INFO", loan, tFor("ja"), hasKeyFor("ja"))).toBe("追加資料が必要です");
    expect(staffStatusLabel("ACCEPTED", loan, tFor("en"), hasKeyFor("en"))).toBe("Documents complete. Further review pending.");
    expect(staffStatusLabel("ACCEPTED", { ...loan, relocation: true }, tFor("en"), hasKeyFor("en"))).toBe("Documents complete. Allowance decision pending.");
    expect(staffStatusLabel("SOMETHING_ELSE", loan, tFor("en"), hasKeyFor("en"))).toBe("SOMETHING_ELSE");
    expect(staffCorrectionStateLabel("OPEN", tFor("es"), hasKeyFor("es"))).toBe("Pendiente del solicitante");
  });

  it("formats dates per locale and keeps ?lang= on staff navigation", () => {
    const iso = "2026-12-23T06:45:22Z";
    expect(staffDateTime(iso, "en")).not.toBe(iso);
    expect(staffDateTime(iso, "ja")).toContain("2026");
    expect(staffDateTime("not a date", "en")).toBe("not a date");
    expect(withLangQuery("/staff/cases/c_1", "?lang=ja")).toBe("/staff/cases/c_1?lang=ja");
    expect(withLangQuery("/staff", "")).toBe("/staff");
    expect(withLangQuery("/staff?lang=en", "?lang=ja")).toBe("/staff?lang=en");
  });

  it("has every staffConsole key in all four languages", () => {
    const keys = Object.keys(LOCALE_DICTIONARIES["zh-CN"]).filter((k) => k.startsWith("staffConsole."));
    expect(keys.length).toBeGreaterThan(30);
    for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
      for (const k of keys) expect(LOCALE_DICTIONARIES[locale][k], locale + " " + k).toBeTruthy();
    }
    // Non-Chinese dictionaries must not keep the English console text.
    for (const locale of ["zh-CN", "ja", "es"] as const) {
      expect(LOCALE_DICTIONARIES[locale]["staffConsole.title"]).not.toBe("Staff & Admin Console");
      expect(LOCALE_DICTIONARIES[locale]["staffConsole.reviewCase"]).not.toBe("Review Case");
    }
  });
});
