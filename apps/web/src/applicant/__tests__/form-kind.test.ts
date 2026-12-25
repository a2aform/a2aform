import { describe, expect, it } from "vitest";
import { displayFieldValue, isRelocationForm } from "../form-kind";
import { formatMessage } from "../../i18n";
import type { Field } from "../types";

const t = (locale: "zh-CN" | "en" | "ja" | "es") => (key: string) => formatMessage(locale, key);

describe("generic form display helpers (round 17)", () => {
  // Round 20: relocation wording is decided by the form slug, not by legacy relocation rule types.
  // The round 17 assertion that any form with relocation signing rules is a relocation form was
  // replaced by this stronger check (a custom form reusing those rules is generic).
  it("treats only the built-in relocation forms (by slug) as relocation forms", () => {
    const relocationRules = [{ op: "dateOrder", keys: [], code: "INVALID_RANGE" }, { op: "allPartiesSigned", keys: [], code: "SIGNATURES_INCOMPLETE" }];
    for (const slug of ["relocation", "relocation-webonly", "relocation-private"]) {
      expect(isRelocationForm({ slug, rules: relocationRules } as never)).toBe(true);
      expect(isRelocationForm({ slug, rules: [] } as never)).toBe(true);
    }
    expect(isRelocationForm({ slug: "custom-lease", rules: relocationRules } as never)).toBe(false);
    expect(isRelocationForm({ slug: "relocation-copy", rules: relocationRules } as never)).toBe(false);
    expect(isRelocationForm({ rules: relocationRules } as never)).toBe(false);
    expect(isRelocationForm({ slug: "supplier-onboarding", rules: [{ op: "format", keys: ["contactEmail"], code: "INVALID_EMAIL" }] } as never)).toBe(false);
    expect(isRelocationForm({ rules: [] } as never)).toBe(false);
    expect(isRelocationForm(null)).toBe(false);
  });

  it("shows select option labels and yes/no for booleans in four languages", () => {
    const select: Field = { key: "equipmentType", type: "select", required: true, webOnly: false, label: "Equipment type", options: [{ value: "camera", label: "Camera" }] };
    expect(displayFieldValue(select, "camera", t("en"))).toBe("Camera");
    expect(displayFieldValue(select, "unknown", t("en"))).toBe("unknown");
    const bool: Field = { key: "agreeTerms", type: "boolean", required: true, webOnly: false, label: "Agree" };
    expect(displayFieldValue(bool, true, t("zh-CN"))).toBe("是");
    expect(displayFieldValue(bool, false, t("en"))).toBe("No");
    expect(displayFieldValue(bool, true, t("ja"))).toBe("はい");
    expect(displayFieldValue(bool, false, t("es"))).toBe("No");
    expect(displayFieldValue(bool, null, t("en"))).toBe("None");
  });

  it("has generic accepted and correction wording in all four languages", () => {
    for (const l of ["zh-CN", "en", "ja", "es"] as const) {
      for (const key of ["status.ACCEPTED.generic", "status.acceptedNote.generic", "correction.items"]) {
        const msg = formatMessage(l, key);
        expect(msg).not.toBe(key);
        expect(msg).not.toMatch(/补贴|subsidy|allowance|手当|签署证明|proof of signing/i);
      }
    }
  });

  it("keeps line breaks and markup characters of textarea values as plain text", () => {
    const area: Field = { key: "usageDetails", type: "textarea", required: true, webOnly: false, label: "Usage details" };
    const value = "第一行\n第二行 <b>bold</b>\n<script>alert(1)</script>";
    expect(displayFieldValue(area, value, t("en"))).toBe(value);
    expect(displayFieldValue(area, "", t("en"))).toBe("None");
  });
});
