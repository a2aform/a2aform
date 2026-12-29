import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatMessage, I18nProvider, SUPPORTED_LOCALES, type SupportedLocale } from "../../i18n";
import { copyText, publicFormLink } from "../form-link";
import type { CaseSummary, Manifest } from "../types";
import { FormEntryView, type FormEntryViewProps } from "../views/FormEntryView";

const form: Manifest = {
  slug: "onboarding",
  title: "Onboarding",
  recipient: "Example",
  formVersion: 3,
  purpose: "Register",
  languages: ["zh-CN", "en", "ja", "es"],
  defaultLanguage: "en",
  auth: "organization",
  capabilities: { web: true, a2a: true, mcp: false },
  fields: [
    { key: "team", label: "Team", required: true, type: "text", webOnly: false, pasteAllowed: true },
  ],
};

function entry(locale: SupportedLocale, props: Partial<FormEntryViewProps> = {}) {
  return renderToStaticMarkup(React.createElement(I18nProvider, {
    initialLocale: locale,
    children: React.createElement(FormEntryView, {
      manifest: form,
      session: { signedIn: false },
      cases: [],
      modelEnabled: true,
      onSignIn: vi.fn(),
      onStartSelf: vi.fn(),
      onStartExtract: vi.fn(),
      onResumeCase: vi.fn(),
      ...props,
    }),
  }));
}

describe("one-link handoff", () => {
  it("copies only the public form URL, including on a self-hosted origin", async () => {
    const link = publicFormLink(
      "https://forms.example:8443/confirm/private?caseId=private&lang=ja#private",
      form.slug,
    );
    expect(link).toBe("https://forms.example:8443/f/onboarding");
    const writeText = vi.fn().mockResolvedValue(undefined);
    const browser = { clipboard: { writeText } as unknown as Clipboard };
    expect(await copyText(link!, browser)).toBe(true);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("https://forms.example:8443/f/onboarding");
    writeText.mockRejectedValueOnce(new Error("denied"));
    expect(await copyText(link!, browser)).toBe(false);
    expect(await copyText(link!, { clipboard: undefined } as unknown as Navigator)).toBe(false);
  });

  it("never shares a private route disguised as a slug or a non-web origin", () => {
    for (const slug of ["../confirm/id", "a?code=123", "a#private", "a/b", ""]) {
      expect(publicFormLink("https://forms.example/", slug)).toBeNull();
    }
    expect(publicFormLink("file:///forms/", form.slug)).toBeNull();
  });

  it.each(SUPPORTED_LOCALES)("offers a single direct copy action before and after login in %s", (locale) => {
    for (const signedIn of [false, true]) {
      const html = entry(locale, { session: { signedIn } });
      expect(html.match(/data-testid="copy-form-link"/g)).toHaveLength(1);
      expect(html).toContain(formatMessage(locale, "entry.copyLink"));
      expect(html).toContain(formatMessage(locale, "entry.linkHint"));
      expect(html).toContain(formatMessage(locale, signedIn ? "action.start" : "entry.signInToFill"));
      expect(html.includes('data-testid="start-case"')).toBe(signedIn);
      expect(html.includes(formatMessage(locale, "action.paste"))).toBe(signedIn);
      expect(html).toContain("<details><summary");
      expect(html).not.toMatch(/<textarea|<pre|role="dialog"|MCP|OAuth|JSON|<details open/);
    }
  });

  it("respects private and web-only forms, service settings and isolated sessions", () => {
    for (const manifest of [
      { ...form, paused: true },
      { ...form, isPrivate: true },
      { ...form, visibility: "private" },
      { ...form, capabilities: { web: true, mcp: false, a2a: false } },
    ]) {
      expect(entry("en", { manifest })).not.toContain("copy-form-link");
    }
    expect(entry("en", { modelEnabled: false })).not.toContain("copy-form-link");
    const anonymous = entry("en", { session: { signedIn: true, kind: "ANONYMOUS" } });
    expect(anonymous).not.toContain("copy-form-link");
    expect(anonymous).toContain("anonymous-mode-notice");
  });

  it("prioritizes corrections and personal confirmation, including while paused", () => {
    const statuses: CaseSummary["status"][] = ["DRAFT", "WITHDRAWN", "AWAITING_CONFIRMATION", "NEEDS_INFO"];
    const cases = statuses.map((status) => ({
      caseId: status, status, formVersion: 3, version: 1, updatedAt: "2026-12-12T10:00:00Z",
    }));
    expect(entry("zh-CN", { cases })).not.toContain("resume-case-");
    const html = entry("zh-CN", { cases, session: { signedIn: true }, manifest: { ...form, paused: true } });
    expect(html).not.toContain("start-case");
    expect(html.match(/resume-case-[A-Z_]+/g)).toEqual([
      "resume-case-NEEDS_INFO", "resume-case-AWAITING_CONFIRMATION", "resume-case-DRAFT",
    ]);
    expect(html).toContain("补交材料");
    expect(html).toContain("前往本人确认");
    expect(html).toContain("继续办理");
  });
});
