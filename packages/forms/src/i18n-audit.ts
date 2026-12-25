// A2A Form · G05 · Four-language (zh-CN, en, ja, es) translation completeness & status auditor.
// Classifies every translatable slot as translated, missing_critical, fallback, or pending_review.
// Missing critical translations block publishing the corresponding locale as an official instance (TH-012 / AF-054).
import { LOCALES, type Locale, type LocalizedText } from "./model.ts";
import type { BuilderDocument } from "./builder-model.ts";

export type TranslationSlotStatus = "translated" | "missing_critical" | "fallback" | "pending_review";

export interface TranslationSlotEntry {
  slotPath: string;
  critical: boolean;
  status: TranslationSlotStatus;
  value: string;
  fallbackLocale?: Locale;
}

export interface LocaleTranslationAudit {
  locale: Locale;
  totalSlots: number;
  translatedCount: number;
  missingCriticalCount: number;
  fallbackCount: number;
  pendingReviewCount: number;
  completionPercent: number;
  publishable: boolean;
  missingCriticalPaths: string[];
  fallbackPaths: string[];
  pendingReviewPaths: string[];
  slots: TranslationSlotEntry[];
}

export interface BuilderTranslationMatrix {
  defaultLocale: Locale;
  locales: LocaleTranslationAudit[];
  allPublishable: boolean;
  publishableLocales: Locale[];
  blockedLocales: Locale[];
}

function hasText(text: LocalizedText | undefined, locale: Locale): boolean {
  const v = text?.[locale];
  return typeof v === "string" && v.trim().length > 0;
}

function anyText(text: LocalizedText | undefined): boolean {
  if (!text) return false;
  return Object.values(text).some((v) => typeof v === "string" && v.trim().length > 0);
}

interface SlotDef {
  slotPath: string;
  text: LocalizedText | undefined;
  critical: boolean;
  pendingMap?: Partial<Record<Locale, boolean>>;
}

function collectSlots(doc: BuilderDocument): SlotDef[] {
  const slots: SlotDef[] = [];
  const pendingOf = (path: string) => doc.translationPendingReview?.[path];

  slots.push({ slotPath: "title", text: doc.title, critical: true, pendingMap: pendingOf("title") });
  slots.push({ slotPath: "recipient", text: doc.recipient, critical: true, pendingMap: pendingOf("recipient") });
  slots.push({ slotPath: "purpose", text: doc.purpose, critical: true, pendingMap: pendingOf("purpose") });
  if (anyText(doc.description)) {
    slots.push({ slotPath: "description", text: doc.description, critical: false, pendingMap: pendingOf("description") });
  }
  if (anyText(doc.submissionPrompt)) {
    slots.push({ slotPath: "submissionPrompt", text: doc.submissionPrompt, critical: false, pendingMap: pendingOf("submissionPrompt") });
  }
  if (anyText(doc.privacyNotice)) {
    slots.push({ slotPath: "privacyNotice", text: doc.privacyNotice, critical: false, pendingMap: pendingOf("privacyNotice") });
  }
  if (anyText(doc.simulationGuide)) {
    slots.push({ slotPath: "simulationGuide", text: doc.simulationGuide, critical: false, pendingMap: pendingOf("simulationGuide") });
  }

  for (const sec of doc.sections) {
    slots.push({
      slotPath: `sections.${sec.sectionId}.title`,
      text: sec.title,
      critical: false,
      pendingMap: pendingOf(`sections.${sec.sectionId}.title`),
    });
  }

  for (const f of doc.fields) {
    slots.push({
      slotPath: `fields.${f.key}.label`,
      text: f.label,
      critical: true,
      pendingMap: f.translationPendingReview ?? pendingOf(`fields.${f.key}.label`),
    });
    if (anyText(f.help)) {
      slots.push({
        slotPath: `fields.${f.key}.help`,
        text: f.help,
        critical: false,
        pendingMap: pendingOf(`fields.${f.key}.help`),
      });
    }
    for (const o of f.options ?? []) {
      slots.push({
        slotPath: `fields.${f.key}.options.${o.value}`,
        text: o.label,
        critical: true,
        pendingMap: pendingOf(`fields.${f.key}.options.${o.value}`),
      });
    }
    for (const c of f.children ?? []) {
      slots.push({
        slotPath: `fields.${f.key}.children.${c.key}.label`,
        text: c.label,
        critical: true,
        pendingMap: c.translationPendingReview ?? pendingOf(`fields.${f.key}.children.${c.key}.label`),
      });
      if (anyText(c.help)) {
        slots.push({
          slotPath: `fields.${f.key}.children.${c.key}.help`,
          text: c.help,
          critical: false,
          pendingMap: pendingOf(`fields.${f.key}.children.${c.key}.help`),
        });
      }
      for (const o of c.options ?? []) {
        slots.push({
          slotPath: `fields.${f.key}.children.${c.key}.options.${o.value}`,
          text: o.label,
          critical: true,
          pendingMap: pendingOf(`fields.${f.key}.children.${c.key}.options.${o.value}`),
        });
      }
    }
  }

  for (const att of doc.attachmentRequirements) {
    if (!doc.fields.some((f) => f.key === att.fieldPath)) {
      slots.push({
        slotPath: `attachmentRequirements.${att.requirementId}.label`,
        text: att.label,
        critical: true,
        pendingMap: pendingOf(`attachmentRequirements.${att.requirementId}.label`),
      });
    }
  }

  for (const vr of doc.validationRules) {
    if (anyText(vr.localizedMessage)) {
      slots.push({
        slotPath: `validationRules.${vr.ruleId}.localizedMessage`,
        text: vr.localizedMessage,
        critical: false,
        pendingMap: pendingOf(`validationRules.${vr.ruleId}.localizedMessage`),
      });
    }
  }

  return slots;
}

/**
 * Audits all enabled locales (or all 4 standard locales) across every translatable slot.
 */
export function auditBuilderTranslations(
  doc: BuilderDocument,
  localesToCheck: readonly Locale[] = doc.supportedLocales.length > 0 ? doc.supportedLocales : LOCALES,
): BuilderTranslationMatrix {
  const slotDefs = collectSlots(doc);
  const audits: LocaleTranslationAudit[] = localesToCheck.map((locale) => {
    const slots: TranslationSlotEntry[] = [];
    const missingCriticalPaths: string[] = [];
    const fallbackPaths: string[] = [];
    const pendingReviewPaths: string[] = [];
    let translatedCount = 0;

    for (const def of slotDefs) {
      if (hasText(def.text, locale)) {
        const pending = Boolean(def.pendingMap?.[locale]);
        if (pending) {
          pendingReviewPaths.push(def.slotPath);
          slots.push({
            slotPath: def.slotPath,
            critical: def.critical,
            status: "pending_review",
            value: def.text![locale]!,
          });
        } else {
          translatedCount++;
          slots.push({
            slotPath: def.slotPath,
            critical: def.critical,
            status: "translated",
            value: def.text![locale]!,
          });
        }
      } else if (def.critical) {
        missingCriticalPaths.push(def.slotPath);
        slots.push({
          slotPath: def.slotPath,
          critical: true,
          status: "missing_critical",
          value: "",
        });
      } else {
        const fbLocale = hasText(def.text, doc.defaultLocale)
          ? doc.defaultLocale
          : LOCALES.find((l) => hasText(def.text, l));
        fallbackPaths.push(def.slotPath);
        slots.push({
          slotPath: def.slotPath,
          critical: false,
          status: "fallback",
          value: fbLocale ? def.text![fbLocale]! : "",
          fallbackLocale: fbLocale,
        });
      }
    }

    const totalSlots = slotDefs.length;
    const completionPercent = totalSlots === 0 ? 100 : Math.round(((translatedCount + pendingReviewPaths.length) / totalSlots) * 100);
    return {
      locale,
      totalSlots,
      translatedCount,
      missingCriticalCount: missingCriticalPaths.length,
      fallbackCount: fallbackPaths.length,
      pendingReviewCount: pendingReviewPaths.length,
      completionPercent,
      publishable: missingCriticalPaths.length === 0,
      missingCriticalPaths,
      fallbackPaths,
      pendingReviewPaths,
      slots,
    };
  });

  const publishableLocales = audits.filter((a) => a.publishable).map((a) => a.locale);
  const blockedLocales = audits.filter((a) => !a.publishable).map((a) => a.locale);
  return {
    defaultLocale: doc.defaultLocale,
    locales: audits,
    allPublishable: blockedLocales.length === 0,
    publishableLocales,
    blockedLocales,
  };
}
