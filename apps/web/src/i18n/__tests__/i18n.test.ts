import { describe, expect, it } from "vitest";
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  formatMessage,
  normalizeLocale,
} from "../index";

describe("i18n dictionaries & formatting (AF-004, AF-005, AF-029)", () => {
  it("normalizes supported locales and falls back unconfigured fr to zh-CN (AF-004)", () => {
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("ja")).toBe("ja");
    expect(normalizeLocale("es")).toBe("es");
    expect(normalizeLocale("fr")).toBe("zh-CN");
    expect(normalizeLocale("de-DE")).toBe("zh-CN");
    expect(normalizeLocale(undefined)).toBe("zh-CN");
  });

  it("keeps identical keys and placeholder shapes across all 4 locales", () => {
    const baseKeys = Object.keys(LOCALE_DICTIONARIES["zh-CN"]).sort();
    expect(baseKeys.length).toBeGreaterThanOrEqual(100);
    for (const lang of SUPPORTED_LOCALES) {
      const dict = LOCALE_DICTIONARIES[lang];
      expect(Object.keys(dict).sort()).toEqual(baseKeys);
      for (const [k, v] of Object.entries(dict)) {
        expect(v.trim().length, `${lang}:${k}`).toBeGreaterThan(0);
      }
    }
  });

  it("formats LEASE_NO_MISMATCH with actual and expected numbers in all 4 locales without raw braces (AF-005)", () => {
    for (const lang of SUPPORTED_LOCALES) {
      const msg = formatMessage(lang, "issue.LEASE_NO_MISMATCH", {
        actual: "ZL-1730",
        expected: "ZL-2846",
      });
      expect(msg).toContain("ZL-1730");
      expect(msg).toContain("ZL-2846");
      expect(msg).not.toContain("{");
      expect(msg).not.toContain("}");
    }
  });

  it("keeps ACCEPTED status distinct from subsidy approval in all 4 locales (AF-029)", () => {
    expect(formatMessage("zh-CN", "status.ACCEPTED")).toContain("待审批");
    expect(formatMessage("en", "status.ACCEPTED").toLowerCase()).toContain("pending");
    expect(formatMessage("ja", "status.ACCEPTED")).toContain("審査");
    expect(formatMessage("es", "status.ACCEPTED").toLowerCase()).toContain("pendiente");
  });

  it("never exposes bare keys or unreplaced placeholders when missing key or variable", () => {
    expect(formatMessage("en", "nonexistent.key", undefined, "Safe fallback")).toBe("Safe fallback");
    const missingVar = formatMessage("en", "issue.LEASE_NO_MISMATCH", { actual: "ZL-1730" });
    expect(missingVar).not.toContain("{");
    expect(missingVar).not.toContain("}");
  });
});
