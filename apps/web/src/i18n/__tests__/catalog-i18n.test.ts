import { describe, expect, it } from "vitest";
import {
  LOCALE_DICTIONARIES,
  SUPPORTED_LOCALES,
  checkTranslationCompleteness,
  formatMessage,
  getLanguageDisplayName,
  resolveLocalizedText,
  validateLocaleDictionaries,
} from "../index";

describe("G04 4-language catalog i18n & TH-012 translation completeness", () => {
  it("validates 100% key and {placeholder} parity across zh-CN, en, ja, es", () => {
    const report = validateLocaleDictionaries();
    expect(report.errors).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.keyCount).toBeGreaterThan(700);
  });

  it("provides distinct localized strings for all 10 contribution statuses separate from 6 case statuses", () => {
    const contributionStatuses = [
      "DRAFT",
      "SUBMITTED",
      "SCREENING",
      "IN_REVIEW",
      "CHANGES_REQUESTED",
      "APPROVED",
      "PUBLISHED",
      "REJECTED",
      "WITHDRAWN",
      "DELISTED",
    ] as const;

    for (const loc of SUPPORTED_LOCALES) {
      for (const st of contributionStatuses) {
        const text = formatMessage(loc, `contribution.status.${st}`);
        expect(text.length, `${loc}:${st}`).toBeGreaterThan(0);
        expect(text).not.toContain("{");
      }
      // Contribution SUBMITTED wording is distinct from Case SUBMITTED wording
      expect(formatMessage(loc, "contribution.status.SUBMITTED")).not.toBe(
        formatMessage(loc, "status.SUBMITTED"),
      );
    }
  });

  it("TH-012: identifies missing translations, falls back safely, and blocks publishing locales with missing critical strings", () => {
    const partial = {
      "zh-CN": "新员工入职",
      en: "Employee Onboarding",
      // ja and es intentionally missing
    };

    const jaResolved = resolveLocalizedText(partial, "ja", "zh-CN");
    expect(jaResolved.isFallback).toBe(true);
    expect(jaResolved.resolvedLocale).toBe("zh-CN");
    expect(jaResolved.text).toBe("新员工入职");

    const enResolved = resolveLocalizedText(partial, "en", "zh-CN");
    expect(enResolved.isFallback).toBe(false);
    expect(enResolved.resolvedLocale).toBe("en");
    expect(enResolved.text).toBe("Employee Onboarding");

    const report = checkTranslationCompleteness([
      { key: "title", critical: true, value: partial },
      { key: "optionalNote", critical: false, value: { "zh-CN": "备注" } },
    ]);
    expect(report.complete).toBe(false);
    expect(report.missingLocales).toEqual(["en", "ja", "es"]);
    // Only ja and es are blocked from formal publication because optionalNote is non-critical
    expect(report.publishBlockedLocales).toEqual(["ja", "es"]);
  });

  it("displays original form language separately from UI locale", () => {
    expect(getLanguageDisplayName("en", "zh-CN")).toContain("英语");
    expect(getLanguageDisplayName("ja", "en")).toContain("Japanese");
    expect(getLanguageDisplayName("zh-CN", "ja")).toContain("中国語");
    expect(getLanguageDisplayName("es", "es")).toBe("Español");
  });

  it("interpolates new catalog parameterized keys without stray braces in all 4 languages", () => {
    for (const loc of SUPPORTED_LOCALES) {
      const countMsg = formatMessage(loc, "catalog.search.resultCount", { count: 13 });
      expect(countMsg).toContain("13");
      expect(countMsg).not.toContain("{");

      const detailLang = formatMessage(loc, "catalog.detail.uiVsSourceLang", {
        uiLang: "English",
        sourceLang: "日本語",
      });
      expect(detailLang).toContain("English");
      expect(detailLang).toContain("日本語");
      expect(detailLang).not.toContain("{");

      const keys = Object.keys(LOCALE_DICTIONARIES[loc]);
      expect(keys).toContain("catalog.sim.zeroSideEffectsTitle");
      expect(keys).toContain("catalog.downloads.mode.offline");
      expect(keys).toContain("catalog.contribute.submitConfirm");
    }
  });
});
