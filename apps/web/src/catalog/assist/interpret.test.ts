import { describe, expect, it } from "vitest";
import { interpret, type HelpLocale } from "./interpret";

describe("Local help · natural-language form discovery", () => {
  it.each([
    ["zh-CN", "我要去美国旅游，不知道该填哪张表", "护照"],
    ["en", "I'm going to the U.S. on vacation. Which form do I need?", "passport"],
    ["ja", "アメリカへ旅行に行きたい。どの書類が必要？", "パスポート"],
    ["es", "Quiero viajar a Estados Unidos, ¿qué formulario necesito?", "pasaporte"],
  ] as const)("clarifies travel context in %s instead of deciding immigration status", (locale, text, word) => {
    const reply = interpret(text, locale);
    expect(reply).toMatchObject({ kind: "task", query: "DS-160", scenarioId: "us-ds160" });
    expect(reply.hint).toContain(word);
    expect(reply.items.length).toBeGreaterThan(0);
  });

  it.each([
    ["ＤＳ－１６０", "us-ds160"],
    ["Form 1040", "us-1040"],
    ["别人借钱一直不还，我想起诉他", "cn-civil-loan"],
    ["我刚入职，HR 发了表格", "onboarding"],
    ["I need to onboard a supplier", "supplier"],
    ["安家补贴申请", "relocation"],
    ["Inscripción al evento", "event"],
    ["出張費を精算したい", "travel-expense"],
    ["I need to request leave", "leave"],
    ["设备领用申请", "device"],
    ["サークル入会", "club"],
    ["志愿者登记", "volunteer"],
    ["declaración patrimonial", "asset-interest-disclosure"],
  ])("suggests a matching practice option for %s", (text, scenarioId) => {
    const answer = interpret(text, "zh-CN");
    expect(answer).toMatchObject({ kind: "task", scenarioId });
    expect(answer.query).toBeTruthy();
    expect(answer.items.length).toBeGreaterThan(0);
  });

  it("does not imply a specific region or form from ambiguous words", () => {
    for (const text of ["申请签证", "个人所得税申报", "我要到法院提交材料", "家庭财产申报", "办理日本签证"]) {
      const result = interpret(text, "en");
      expect(result.scenarioId).toBeUndefined();
      expect(result.hint).toContain("?");
    }
  });

  it("picks matched codes ahead of broader topics without echoing free text", () => {
    const result = interpret("我的邮箱 test@example.org 入职填写 W-4", "zh-CN");
    expect(result).toMatchObject({ query: "W-4", kind: "task" });
    expect(result.scenarioId).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("test@example.org");
    expect(interpret("Not sure what to do, reference 210407", "en")).toMatchObject({ kind: "unknown", query: "" });
  });
});

describe("Local help · links", () => {
  const w4 = "https://www.irs.gov/forms-pubs/about-form-w-4";
  it("identifies the exact source without preserving tracking or account parameters", () => {
    const result = interpret("请帮我看 " + w4 + "?ref=test-id#details", "zh-CN");
    expect(result).toMatchObject({ kind: "url", query: "W-4", sourceUrl: w4 });
    expect(JSON.stringify(result)).not.toContain("test-id");
    expect(interpret("https://www.irs.gov/pub/irs-pdf/fw4.pdf", "ja").query).toBe("W-4");
  });
  it.each([
    "https://example.org/?form=W4", "https://www.irs.gov.example.org/forms-pubs/about-form-w-4",
    "https://127.0.0.1/W-4", "http://www.irs.gov/forms-pubs/about-form-w-4",
    "https://account@www.irs.gov/forms-pubs/about-form-w-4", "javascript:alert('W-4')",
    "https://www.irs.gov/forms-pubs/about-form-w-4/other",
  ])("never suggests arbitrary URLs or matches their embedded text (%s)", (url) => {
    const result = interpret(url, "en");
    expect(result.sourceUrl).toBeUndefined();
    expect(result.scenarioId).toBeUndefined();
    expect(result.query).toBe("");
  });
});

describe("Local help · correction notices", () => {
  it("keeps the original wording, targets only reported problems and omits personal text from lookups", () => {
    const text = "申请退回。身份证上传了背面，请补传正面；地址与合同不一致；缺少签字页。电话已核对通过。";
    const result = interpret(text, "zh-CN");
    expect(result).toMatchObject({ kind: "return", query: "" });
    expect(result.items).toHaveLength(3);
    expect(result.items.map(i => i.label).join(",")).toMatch(/正面.*地址.*签/);
    for (const item of result.items) {
      expect(item.evidence).toBeTruthy();
      expect(text).toContain(item.evidence);
    }
  });
  it.each([
    ["en", "Returned: the signature page is missing. The image is blurry."],
    ["ja", "差し戻し：署名がありません。写真が不鮮明です。"],
    ["es", "Solicitud devuelta. Falta la firma. La imagen está borrosa."],
  ] as const)("recognizes two distinct problems in %s", (locale: HelpLocale, notice) => {
    const result = interpret(notice, locale);
    expect(result.kind).toEqual("return");
    expect(result.items).toHaveLength(2);
    expect(result.items.every(item => notice.includes(item.evidence!))).toBe(true);
  });
  it.each([
    ["zh-CN", "材料被退回了，通知说身份证照片模糊，申请表缺少签名。", "我想去美国旅游", "入职表怎么填"],
    ["en", "My form was returned. The ID photo is blurry and my signature is missing.", "Visiting the US", "Starting a new job"],
    ["ja", "書類が差し戻されました。身分証の写真が不鮮明で、署名がありません。", "米国へ観光に行く", "入社手続き"],
    ["es", "Me devolvieron el formulario. La foto del documento es borrosa y falta mi firma.", "Viajar a EE. UU.", "Empezar un trabajo"],
  ] as const)("handles all homepage examples in %s", (locale, rejection, visa, hire) => {
    expect(interpret(rejection, locale).items).toHaveLength(2);
    expect(interpret(visa, locale).scenarioId).toEqual("us-ds160");
    expect(interpret(hire, locale).scenarioId).toEqual("onboarding");
  });

  it("does not invent rejected fields", () => {
    expect(interpret("我被退回了", "zh-CN")).toMatchObject({ kind: "return", items: [], query: "" });
    expect(interpret("退件原因：照片模糊，地址已核实，签名已通过。", "zh-CN").items).toHaveLength(1);
    expect(interpret("申请退回。请补交无犯罪记录证明。", "zh-CN").items[0]?.evidence).toContain("无犯罪记录证明");
    expect(interpret("报销已通过，照片清晰，签字齐全", "zh-CN").kind).not.toBe("return");
    expect(interpret("I need my tax return (form 1040)", "en").kind).toBe("task");
  });
});
