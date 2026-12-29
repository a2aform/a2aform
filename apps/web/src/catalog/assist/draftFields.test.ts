import { describe, expect, it } from "vitest";
import { fieldTip, problem, suggestFields, translatedLabel } from "./draftFields";
import { interpret } from "./interpret";
import { msg } from "./words";

describe("Private browser drafts", () => {
  it("keeps existing entries and respects both styles of required mark", () => {
    const fields = suggestFields("Full Name: Test User\nEmail*:\n姓名＊\n電話番号：00001");
    expect(fields.map((f) => f.value)).toEqual(["Test User", "", "", "00001"]);
    expect(fields.map((f) => f.required)).toEqual([false, true, true, false]);
    const email = fields[1]!;
    expect(problem(email, "")).toBe("error");
    expect(problem(email, "test @example.test")).toBe("format");
    expect(problem(email, "name@example.test")).toBeNull();
    expect(problem(fields[0]!, "")).toBeNull();
  });

  it("ignores arbitrary prose, signature lines, passwords, and links", () => {
    expect(
      suggestFields(
        "These are instructions.\nSignature of applicant: ____\nContraseña:\n签字：\nhttps://example.org:",
      ),
    ).toEqual([]);
    expect(suggestFields("Department: ___\nDepartment: ___").map((f) => f.id)).toEqual(["row-0", "row-1"]);
  });

  it("recognizes questions about common field labels without inserting the example", () => {
    expect(suggestFields("Given names 怎么填？")[0]).toMatchObject({ label: "Given names", value: "" });
    expect(fieldTip("Given names", "zh-CN")).toContain("小明");
    expect(fieldTip("Surname", "zh-CN")).toContain("王");
    expect(fieldTip("F01", "en")).toBeUndefined();
    expect(suggestFields("What does mailing address mean?")[0]?.label).toBe("mailing address");
  });

  it("does not lose labels across languages", () => {
    expect(translatedLabel("Given Name", "zh-CN")).toBe("名 · Given Name");
    expect(translatedLabel("氏名", "en")).toContain("Full name");
    expect(translatedLabel("Address", "es")).toContain("Dirección");
    expect(translatedLabel("DOB", "ja")).toContain("生年月日");
    expect(translatedLabel("Unit of work", "ja")).toBe("Unit of work");
  });

  it("checks mandatory checkboxes and limits extracted rows", () => {
    const box = { id: "box", label: "Terms", type: "checkbox" as const, value: "false", required: true };
    expect(problem(box, "false")).toBe("error");
    expect(problem(box, "true")).toBeNull();
    expect(suggestFields("Email:\n".repeat(90))).toHaveLength(60);
  });

  it.each(["zh-CN", "en", "ja", "es"] as const)("matches the actual %s home examples", (locale) => {
    const m = msg(locale);
    expect(interpret(m("hire"), locale).scenarioId).toBe("onboarding");
    expect(interpret(m("visa"), locale).scenarioId).toBe("us-ds160");
    expect(interpret(m("sample"), locale).items).toHaveLength(2);
  });
});
