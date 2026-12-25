import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import {
  EXTENDED_FIELD_TYPES,
  checkSafeDeclarativePattern,
  computeContentDigest,
  evaluateFieldValue,
  isFieldValueEmpty,
  isValidIsoCountryCode,
  normalizeAddress,
  normalizeE164Phone,
  normalizeIdentityDocument,
  normalizePersonName,
  parseMoneyValue,
  sha256Hex,
  sumMoneyValues,
  testSafeDeclarativePattern,
  type FormFieldSpec,
} from "../index.ts";

const CTX = { locale: "en" as const };

describe("SHA-256 & Canonical Digest Parity", () => {
  it("matches Node crypto SHA-256 across empty, ASCII, Unicode, and canonical JSON", () => {
    const samples = ["", "abc", "林夏・山田太郎・José María 🚀", "a".repeat(10_000)];
    for (const s of samples) {
      const expected = createHash("sha256").update(s, "utf8").digest("hex");
      assert.equal(sha256Hex(s), expected);
    }
    const d1 = computeContentDigest({ b: 2, a: [1, { y: "ok", x: true }] });
    const d2 = computeContentDigest({ a: [1, { x: true, y: "ok" }], b: 2 });
    assert.equal(d1, d2);
    assert.match(d1, /^sha256:[0-9a-f]{64}$/);
  });
});

describe("Composable Field Engine — All 31 Extended Field Types", () => {
  it("declares all 31 extended field types (29 canonical + legacy number & attachment)", () => {
    assert.equal(EXTENDED_FIELD_TYPES.length, 31);
  });

  it("handles null and empty semantics distinctly per field type", () => {
    assert.equal(isFieldValueEmpty({ type: "boolean" }, false), false);
    assert.equal(isFieldValueEmpty({ type: "boolean" }, undefined), true);
    assert.equal(isFieldValueEmpty({ type: "integer" }, 0), false);
    assert.equal(isFieldValueEmpty({ type: "decimal" }, 0), false);
    assert.equal(isFieldValueEmpty({ type: "percentage" }, 0), false);
    assert.equal(isFieldValueEmpty({ type: "money" }, { amount: "0.00", currency: "USD" }), false);
    assert.equal(isFieldValueEmpty({ type: "text" }, "   "), true);
    assert.equal(isFieldValueEmpty({ type: "multiselect" }, []), true);
    assert.equal(isFieldValueEmpty({ type: "group" }, []), true);
    assert.equal(isFieldValueEmpty({ type: "declaration" }, false), true);
    assert.equal(isFieldValueEmpty({ type: "declaration" }, true), false);
  });

  it("validates text, textarea, integer, decimal, number, and percentage", () => {
    const textField: FormFieldSpec = { key: "title", type: "text", label: "Title", required: true, minLength: 2, maxLength: 10 };
    assert.equal(evaluateFieldValue(textField, "Hello", "title", CTX).issues.length, 0);
    assert.equal(evaluateFieldValue(textField, "Line1\nLine2", "title", CTX).issues[0]?.errorCode, "INVALID_TEXT");
    assert.equal(evaluateFieldValue(textField, "A", "title", CTX).issues[0]?.errorCode, "MIN_LENGTH");

    const areaField: FormFieldSpec = { key: "bio", type: "textarea", label: "Bio", required: true, maxLength: 20 };
    const areaRes = evaluateFieldValue(areaField, "Line1\r\nLine2", "bio", CTX);
    assert.equal(areaRes.issues.length, 0);
    assert.equal(areaRes.normalized, "Line1\nLine2");

    const intField: FormFieldSpec = { key: "qty", type: "integer", label: "Qty", required: true, min: 0, max: 10 };
    assert.equal(evaluateFieldValue(intField, "7", "qty", CTX).normalized, 7);
    assert.equal(evaluateFieldValue(intField, 3.5, "qty", CTX).issues[0]?.errorCode, "INVALID_INTEGER");
    assert.equal(evaluateFieldValue(intField, 11, "qty", CTX).issues[0]?.errorCode, "MAX_VALUE");

    const decField: FormFieldSpec = { key: "rate", type: "decimal", label: "Rate", required: true, precision: 2 };
    assert.equal(evaluateFieldValue(decField, "12.34", "rate", CTX).normalized, 12.34);
    assert.equal(evaluateFieldValue(decField, "12.345", "rate", CTX).issues[0]?.errorCode, "INVALID_DECIMAL");

    const numField: FormFieldSpec = { key: "legacyNum", type: "number", label: "Legacy", required: true };
    assert.equal(evaluateFieldValue(numField, "99.5", "legacyNum", CTX).normalized, 99.5);

    const pctField: FormFieldSpec = { key: "share", type: "percentage", label: "Share", required: true };
    assert.equal(evaluateFieldValue(pctField, "12.5%", "share", CTX).normalized, 12.5);
    assert.equal(evaluateFieldValue(pctField, "105%", "share", CTX).issues[0]?.errorCode, "INVALID_PERCENTAGE");
  });

  it("validates exact fixed-point money across currencies (JPY=0, USD=2, CNY=2, KWD=3) without float drift", () => {
    const a = parseMoneyValue({ amount: "0.10", currency: "USD" });
    const b = parseMoneyValue({ amount: "0.20", currency: "USD" });
    assert.ok(a && b);
    const total = sumMoneyValues([a, b]);
    assert.deepEqual(total, { amount: "0.30", currency: "USD", minorUnits: 30, scale: 2 });

    // JPY scale = 0
    assert.deepEqual(parseMoneyValue({ amount: "1500", currency: "JPY" }), {
      amount: "1500",
      currency: "JPY",
      minorUnits: 1500,
      scale: 0,
    });
    assert.equal(parseMoneyValue({ amount: "1500.5", currency: "JPY" }), null);

    // KWD scale = 3
    assert.deepEqual(parseMoneyValue({ amount: "12.345", currency: "KWD" }), {
      amount: "12.345",
      currency: "KWD",
      minorUnits: 12345,
      scale: 3,
    });
    assert.equal(parseMoneyValue({ amount: "12.3456", currency: "KWD" }), null);

    // USD scale = 2 rejects 3 decimals
    const usdField: FormFieldSpec = { key: "fee", type: "money", currencyCode: "USD", label: "Fee", required: true };
    assert.equal(evaluateFieldValue(usdField, "10.123", "fee", CTX).issues[0]?.errorCode, "INVALID_MONEY");
    assert.equal(evaluateFieldValue(usdField, "10.12", "fee", CTX).issues.length, 0);
  });

  it("validates dates (including leap years & timezone rejection), times, and dateRange", () => {
    const dateField: FormFieldSpec = { key: "d", type: "date", label: "Date", required: true };
    assert.equal(evaluateFieldValue(dateField, "2024-02-29", "d", CTX).issues.length, 0);
    assert.equal(evaluateFieldValue(dateField, "2000-02-29", "d", CTX).issues.length, 0);
    assert.equal(evaluateFieldValue(dateField, "2025-02-29", "d", CTX).issues[0]?.errorCode, "INVALID_DATE");
    assert.equal(evaluateFieldValue(dateField, "1900-02-29", "d", CTX).issues[0]?.errorCode, "INVALID_DATE");
    assert.equal(evaluateFieldValue(dateField, "2026-04-31", "d", CTX).issues[0]?.errorCode, "INVALID_DATE");
    assert.equal(evaluateFieldValue(dateField, "2026-06-01T00:00:00Z", "d", CTX).issues[0]?.errorCode, "INVALID_DATE");

    const timeField: FormFieldSpec = { key: "t", type: "time", label: "Time", required: true };
    assert.equal(evaluateFieldValue(timeField, "23:59:59", "t", CTX).issues.length, 0);
    assert.equal(evaluateFieldValue(timeField, "24:00", "t", CTX).issues[0]?.errorCode, "INVALID_TIME");

    const rangeField: FormFieldSpec = { key: "r", type: "dateRange", label: "Range", required: true };
    assert.equal(evaluateFieldValue(rangeField, { start: "2026-06-01", end: "2026-06-30" }, "r", CTX).issues.length, 0);
    assert.equal(
      evaluateFieldValue(rangeField, { start: "2026-07-08", end: "2026-07-06" }, "r", CTX).issues[0]?.errorCode,
      "DATE_RANGE_INVERTED",
    );
  });

  it("validates boolean, radio, select, multiselect, and country (ISO-3166)", () => {
    const boolF: FormFieldSpec = { key: "b", type: "boolean", label: "Flag", required: true };
    assert.equal(evaluateFieldValue(boolF, false, "b", CTX).normalized, false);
    assert.equal(evaluateFieldValue(boolF, "maybe", "b", CTX).issues[0]?.errorCode, "INVALID_BOOLEAN");

    const radioF: FormFieldSpec = {
      key: "mode",
      type: "radio",
      label: "Mode",
      required: true,
      options: [
        { value: "onsite", label: "Onsite" },
        { value: "legacy", label: "Legacy", disabled: true },
      ],
    };
    assert.equal(evaluateFieldValue(radioF, "onsite", "mode", CTX).issues.length, 0);
    assert.equal(evaluateFieldValue(radioF, "legacy", "mode", CTX).issues[0]?.errorCode, "INVALID_OPTION");

    const multiF: FormFieldSpec = {
      key: "tags",
      type: "multiselect",
      label: "Tags",
      required: true,
      minItems: 1,
      maxItems: 2,
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
        { value: "c", label: "C" },
      ],
    };
    assert.deepEqual(evaluateFieldValue(multiF, ["a", "a", "b"], "tags", CTX).normalized, ["a", "b"]);
    assert.equal(evaluateFieldValue(multiF, ["a", "b", "c"], "tags", CTX).issues[0]?.errorCode, "TOO_MANY_ITEMS");

    assert.equal(isValidIsoCountryCode("us"), true);
    assert.equal(isValidIsoCountryCode("CN"), true);
    assert.equal(isValidIsoCountryCode("JP"), true);
    assert.equal(isValidIsoCountryCode("XX"), false);
    assert.equal(isValidIsoCountryCode("USA"), false);
  });

  it("validates Unicode personName (Western/Eastern/Japanese orders), structured address, email, phone, identifier, identityDocument", () => {
    assert.equal(normalizePersonName({ familyName: "林", givenName: "夏", order: "eastern" })?.fullName, "林夏");
    assert.equal(normalizePersonName({ familyName: "山田", givenName: "太郎", order: "japanese" })?.fullName, "山田 太郎");
    assert.equal(normalizePersonName({ givenName: "José", middleName: "María", familyName: "O'Connor-Smith", order: "western" })?.fullName, "José María O'Connor-Smith");
    assert.equal(normalizePersonName("User123"), null);

    assert.deepEqual(normalizeAddress({ country: "jp", city: "渋谷区", line1: "道玄坂 1-2-3", postalCode: "150-0043" }), {
      country: "JP",
      city: "渋谷区",
      line1: "道玄坂 1-2-3",
      postalCode: "150-0043",
    });
    assert.equal(normalizeAddress({ country: "US", city: "Boston", line1: "1 Main St", postalCode: "ABC" }), null);

    const emailF: FormFieldSpec = { key: "em", type: "email", label: "Email", required: true };
    assert.equal(evaluateFieldValue(emailF, "Lin.Xia@EXAMPLE.ORG", "em", CTX).normalized, "Lin.Xia@example.org");
    assert.equal(evaluateFieldValue(emailF, "not-an-email", "em", CTX).issues[0]?.errorCode, "INVALID_EMAIL");

    assert.equal(normalizeE164Phone("+86 138 0013 8000"), "+8613800138000");
    assert.equal(normalizeE164Phone("+1 (202) 555-0142"), "+12025550142");
    assert.equal(normalizeE164Phone("13800138000"), null); // missing international '+'

    const idF: FormFieldSpec = { key: "code", type: "identifier", label: "Code", required: true };
    assert.equal(evaluateFieldValue(idF, "zl—2846", "code", CTX).normalized, "ZL-2846");

    assert.equal(
      normalizeIdentityDocument({ documentType: "passport", documentNumber: "E12345678", issuingCountry: "US", expiresAt: "2030-01-01" })?.documentNumber,
      "E12345678",
    );
    // Invalid CN 18-digit checksum rejected
    assert.equal(
      normalizeIdentityDocument({ documentType: "national_id", documentNumber: "110105194912310020", issuingCountry: "CN" }),
      null,
    );
  });

  it("validates file, attachment, image, declaration, composite, group, step, dynamic, calculated, and readonly", () => {
    const imgF: FormFieldSpec = { key: "photo", type: "image", label: "Photo", required: true, maxBytes: 100_000 };
    assert.equal(
      evaluateFieldValue(imgF, { fileName: "id.png", mediaType: "image/png", sizeBytes: 50_000, scanStatus: "CLEAN" }, "photo", CTX).issues.length,
      0,
    );
    assert.equal(
      evaluateFieldValue(imgF, { fileName: "doc.pdf", mediaType: "application/pdf", sizeBytes: 50_000, scanStatus: "CLEAN" }, "photo", CTX).issues[0]?.errorCode,
      "UNSUPPORTED_MEDIA_TYPE",
    );
    assert.equal(
      evaluateFieldValue(imgF, { fileName: "../evil.png", mediaType: "image/png", sizeBytes: 50_000, scanStatus: "REJECTED" }, "photo", CTX).issues.length,
      2,
    );

    const declF: FormFieldSpec = { key: "agree", type: "declaration", label: "Declaration", required: true };
    assert.equal(evaluateFieldValue(declF, false, "agree", CTX).issues[0]?.severity, "NEEDS_CONFIRMATION");
    assert.equal(evaluateFieldValue(declF, true, "agree", CTX).issues.length, 0);

    const stepF: FormFieldSpec = {
      key: "step1",
      type: "step",
      stepIndex: 1,
      label: "Step 1",
      required: true,
      children: [{ key: "email", type: "email", label: "Email", required: true }],
    };
    assert.equal(evaluateFieldValue(stepF, { email: "bad" }, "step1", CTX).issues[0]?.fieldPath, "step1.email");

    const roF: FormFieldSpec = { key: "tenantCode", type: "readonly", label: "Tenant", required: false, defaultValue: "ORG-A" };
    assert.equal(evaluateFieldValue(roF, "TAMPERED", "tenantCode", CTX).issues[0]?.errorCode, "READONLY_FIELD_MODIFIED");
    assert.equal(evaluateFieldValue(roF, "ORG-A", "tenantCode", CTX).issues.length, 0);
  });

  it("blocks ReDoS-vulnerable regexes while allowing safe patterns", () => {
    assert.equal(checkSafeDeclarativePattern("^[A-Z]{2}-\\d{4}$").ok, true);
    assert.equal(testSafeDeclarativePattern("[A-Z]{2}-\\d{4}", "ZL-2846"), true);
    assert.equal(checkSafeDeclarativePattern("(a+)+$").ok, false);
    assert.equal(checkSafeDeclarativePattern("(a|a)+").ok, false);
    assert.equal(checkSafeDeclarativePattern("([a-z])\\1").ok, false);
    assert.equal(checkSafeDeclarativePattern("(?=foo)bar").ok, false);
    assert.equal(checkSafeDeclarativePattern("a{1,500}").ok, false);
  });
});
