// Round 20: human-readable applicant for the staff review inbox.
// The system stores no display name for principals (principals, identity_links and sessions hold
// only ids, issuer and subject), so the inbox falls back through the sources that do exist:
//   1. a stored display name, if a deployment ever has one (none today);
//   2. the applicant's name field from the latest formal submission, if the locked form defines one;
//   3. the local account username (offline / self-hosted local accounts, migration 0006);
//   4. the principal id.
// Only formal submission snapshots are read, never the applicant's unsubmitted working copy.

export type ApplicantNameSource = "displayName" | "formAnswer" | "localUsername" | "principalId";

export interface ApplicantName {
  name: string;
  source: ApplicantNameSource;
}

export interface ApplicantNameLookup {
  /** Local account usernames for the given principals of one tenant. Missing table -> empty map. */
  localUsernames(tenantId: string, principalIds: readonly string[]): Promise<Map<string, string>>;
  /** Stored display names, when a deployment stores any. Optional. */
  displayNames?(tenantId: string, principalIds: readonly string[]): Promise<Map<string, string>>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);

const MAX_NAME_LENGTH = 120;

/** Field keys that name the applicant, in priority order (compared case-insensitively, _ and - ignored). */
const APPLICANT_NAME_KEYS = ["applicantname", "applicantfullname", "fullname", "name"];

/**
 * Labels of the built-in relocation allowance form's person-name field (renterName), in all four
 * languages plus the seeded Chinese-only variants. That field is the only name the relocation
 * applicant enters; other "...name" fields (company name, file name) are never used.
 */
const RELOCATION_NAME_LABELS = new Set([
  "承租人姓名",
  "tenant's full name",
  "tenant’s full name",
  "賃借人の氏名",
  "nombre completo del arrendatario",
]);

const APPLICANT_WORD = /(申请人|申請人|申請者|申込者|\bapplicant|solicitante)/i;
const NAME_WORD = /(姓名|名称|名字|氏名|名前|\bname\b|nombre)/i;
const OTHER_PERSON_WORD = /(联系人|联系|紧急|家属|亲属|配偶|父母|监护|子女|推荐|担保|经办|审核|见证人|证明人|contact|emergency|family|spouse|parent|guardian|child|referr|guarantor|witness|連絡先|緊急|家族|配偶者|保護者|contacto|emergencia|familiar|cónyuge)/i;
const ORG_WORD = /(公司|企业|单位|机构|文件|附件|银行|账户|账号|company|organi[sz]ation|business|file|bank|account|会社|企業|ファイル|銀行|empresa|archivo|cuenta)/i;

function normKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function labelTexts(field: Obj, def: Obj): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
    else if (isObj(v)) for (const s of Object.values(v)) if (typeof s === "string" && s.trim()) out.push(s.trim());
  };
  push(field.label);
  // Published definitions keep the other languages in def.locales[lang].fields[].
  if (typeof field.key === "string" && isObj(def.locales)) {
    for (const loc of Object.values(def.locales)) {
      if (!isObj(loc) || !Array.isArray(loc.fields)) continue;
      const f = loc.fields.find((x) => isObj(x) && x.key === field.key);
      if (isObj(f)) push(f.label);
    }
  }
  return out;
}

/**
 * Key of the field that holds the applicant's name in this form definition, or null.
 * Only text fields qualify. Priority: applicant-name keys, applicant-name labels, then the
 * relocation tenant-name field.
 */
export function applicantNameFieldKey(definition: unknown): string | null {
  if (!isObj(definition) || !Array.isArray(definition.fields)) return null;
  const fields = definition.fields.filter((f): f is Obj => isObj(f) && typeof f.key === "string" && f.type === "text");
  for (const wanted of APPLICANT_NAME_KEYS) {
    const f = fields.find((x) => normKey(x.key as string) === wanted);
    if (f) return f.key as string;
  }
  // Labels such as "申请人姓名" / "Applicant name", but not a name that belongs to someone else
  // ("紧急联系人姓名", "Emergency contact name").
  const labelled = fields.filter((f) =>
    labelTexts(f, definition).some((l) => APPLICANT_WORD.test(l) && NAME_WORD.test(l) && !ORG_WORD.test(l) && !OTHER_PERSON_WORD.test(l)),
  );
  if (labelled.length === 1) return labelled[0]!.key as string;
  for (const f of fields) {
    if (normKey(f.key as string) === "rentername") return f.key as string;
    if (labelTexts(f, definition).some((l) => RELOCATION_NAME_LABELS.has(l.toLowerCase()))) return f.key as string;
  }
  return null;
}

/** Trimmed single-line name, or null when the answer is not a usable name. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > MAX_NAME_LENGTH ? s.slice(0, MAX_NAME_LENGTH) : s;
}

export function chooseApplicantName(input: {
  principalId: string;
  displayName?: string | null;
  formAnswerName?: string | null;
  localUsername?: string | null;
}): ApplicantName {
  const display = cleanName(input.displayName);
  if (display) return { name: display, source: "displayName" };
  const answer = cleanName(input.formAnswerName);
  if (answer) return { name: answer, source: "formAnswer" };
  const username = cleanName(input.localUsername);
  if (username) return { name: username, source: "localUsername" };
  return { name: input.principalId, source: "principalId" };
}
