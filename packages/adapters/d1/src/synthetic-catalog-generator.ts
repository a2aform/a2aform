/**
 * Deterministic synthetic catalog dataset generator for G03 scale testing & benchmarking.
 * Generates 20,000+ / 50,000+ / 200,000+ realistic multi-country, multi-category,
 * multi-year, multilingual JSONL records on demand without committing bulk raw files.
 */
import type { CatalogEntryKind } from "../../../contracts/src/catalog.ts";

export interface RawCatalogJsonlRecord {
  id: string;
  country: string;
  country_zh?: string;
  country_en?: string;
  title: string;
  code?: string;
  category: string;
  kind: string;
  lang: string;
  publisher?: string;
  url: string;
  source: string;
  checked?: string;
  flags?: string[];
  keywords?: string[];
  actions?: string[];
  submission?: Record<string, unknown>;
  review_status?: string;
}

/**
 * Curated golden records covering all required queries & scenarios:
 * - DS-160 form_page AND DS-160 guide (same topic, separate records & sources)
 * - W-4, 1040 (current 2026 + historical 2023)
 * - 公司入职 / 新员工入职 (redistributable blank template)
 * - 财产与利益申报
 * - 中国法院 / 民间借贷起诉状
 * - 企业税收申报
 * - Edge cases: missing code, unknown lang, long title, same form across countries/years/langs
 */
export function buildGoldenRawRecords(): RawCatalogJsonlRecord[] {
  return [
    {
      id: "raw-us-ds160-form",
      country: "US",
      country_zh: "美国",
      country_en: "United States",
      title: "美国非移民签证 DS-160 在线申请表",
      code: "DS-160",
      category: "visa",
      kind: "form_page",
      lang: "en",
      publisher: "U.S. Department of State",
      url: "https://ceac.state.gov/genniv/",
      source: "travel.state.gov",
      checked: "2026-12-01T00:00:00Z",
      flags: ["year:2026", "topic:us-ds160", "public_affairs_practice_only"],
      keywords: ["美国签证", "美国非移民签证", "DS-160", "nonimmigrant visa", "B1/B2"],
      // Deliberately untrusted raw claims to prove importer NEVER trusts raw permissions!
      actions: ["official_intake", "download_blank"],
      submission: { officialIntakeAuthorized: true },
      review_status: "verified",
    },
    {
      id: "raw-us-ds160-guide",
      country: "US",
      country_zh: "美国",
      country_en: "United States",
      title: "美国签证 DS-160 办理指南与材料清单",
      code: "DS-160",
      category: "visa",
      kind: "guide",
      lang: "zh-CN",
      publisher: "U.S. Department of State Visa Guide",
      url: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
      source: "travel.state.gov",
      checked: "2026-12-01T00:00:00Z",
      flags: ["year:2026", "topic:us-ds160"],
      keywords: ["美国签证", "DS-160", "办理指南", "面签材料"],
      actions: ["view_source"],
      submission: {},
      review_status: "unreviewed",
    },
    {
      id: "raw-us-w4-2026",
      country: "US",
      country_zh: "美国",
      country_en: "United States",
      title: "Form W-4 Employee's Withholding Certificate (2026)",
      code: "W-4",
      category: "tax",
      kind: "form_page",
      lang: "en",
      publisher: "Internal Revenue Service",
      url: "https://www.irs.gov/forms-pubs/about-form-w-4",
      source: "irs.gov",
      checked: "2026-11-15T00:00:00Z",
      flags: ["year:2026", "topic:us-w4"],
      keywords: ["W-4", "withholding", "员工预扣税", "tax"],
      actions: ["view_source"],
      submission: {},
      review_status: "pending",
    },
    {
      id: "raw-us-1040-2026",
      country: "US",
      country_zh: "美国",
      country_en: "United States",
      title: "Form 1040 U.S. Individual Income Tax Return (2026)",
      code: "1040",
      category: "tax",
      kind: "form_page",
      lang: "en",
      publisher: "Internal Revenue Service",
      url: "https://www.irs.gov/forms-pubs/about-form-1040",
      source: "irs.gov",
      checked: "2026-12-10T00:00:00Z",
      flags: ["year:2026", "topic:us-1040"],
      keywords: ["1040", "Form 1040", "individual income tax", "个人所得税", "美国报税"],
      actions: ["view_source", "simulate"],
      submission: {},
      review_status: "pending",
    },
    {
      id: "raw-us-1040-2023-hist",
      country: "US",
      country_zh: "美国",
      country_en: "United States",
      title: "Form 1040 U.S. Individual Income Tax Return (2023 Historical)",
      code: "1040",
      category: "tax",
      kind: "form_page",
      lang: "en",
      publisher: "Internal Revenue Service",
      url: "https://www.irs.gov/pub/irs-prior/f1040--2023.pdf",
      source: "irs.gov",
      checked: "2024-04-01T00:00:00Z",
      flags: ["year:2023", "historical", "topic:us-1040"],
      keywords: ["1040", "Form 1040", "prior year", "historical"],
      actions: ["view_source"],
      submission: {},
      review_status: "historical",
    },
    {
      id: "raw-global-onboarding",
      country: "GLOBAL",
      country_zh: "通用",
      country_en: "Global",
      title: "新员工入职登记与设备领用表",
      code: "HR-ONBOARD-01",
      category: "hr",
      kind: "template",
      lang: "zh-CN",
      publisher: "A2A Form Community",
      url: "https://a2aform.org/templates/onboarding",
      source: "a2aform.org",
      checked: "2026-12-20T00:00:00Z",
      flags: ["year:2026", "topic:onboarding"],
      keywords: ["新员工入职", "公司入职", "员工入职", "Employee Onboarding", "设备领用"],
      actions: ["download_blank", "clone_local", "simulate"],
      submission: {},
      review_status: "verified",
    },
    {
      id: "raw-global-asset-disclosure",
      country: "GLOBAL",
      country_zh: "通用",
      country_en: "Global",
      title: "财产与利益冲突申报演练表",
      code: "COMP-ASSET-01",
      category: "disclosure",
      kind: "simulation",
      lang: "zh-CN",
      publisher: "A2A Form Practice Library",
      url: "https://a2aform.org/simulations/asset-interest-disclosure",
      source: "a2aform.org",
      checked: "2026-12-20T00:00:00Z",
      flags: ["year:2026", "topic:asset-disclosure", "public_affairs_practice_only"],
      keywords: ["财产申报", "财产与利益申报", "资产申报", "interest disclosure"],
      actions: ["simulate"],
      submission: {},
      review_status: "verified",
    },
    {
      id: "raw-cn-court-loan",
      country: "CN",
      country_zh: "中国",
      country_en: "China",
      title: "中国法院民事起诉状（民间借贷纠纷）",
      code: "CN-CIVIL-LOAN",
      category: "court",
      kind: "simulation",
      lang: "zh-CN",
      publisher: "人民法院诉讼服务示例索引",
      url: "https://www.court.gov.cn/susong/minshi-jiedai",
      source: "court.gov.cn",
      checked: "2026-12-15T00:00:00Z",
      flags: ["year:2026", "topic:cn-civil-loan"],
      keywords: ["中国法院", "民间借贷起诉状", "民事起诉状", "人民法院", "民间借贷"],
      actions: ["view_source", "simulate"],
      submission: {},
      review_status: "verified",
    },
    {
      id: "raw-cn-corp-tax",
      country: "CN",
      country_zh: "中国",
      country_en: "China",
      title: "企业税收申报表（企业所得税年度纳税申报）",
      code: "CN-CIT-A100000",
      category: "tax",
      kind: "form_page",
      lang: "zh-CN",
      publisher: "国家税务总局示例索引",
      url: "https://chinatax.gov.cn/forms/cit-annual",
      source: "chinatax.gov.cn",
      checked: "2026-12-18T00:00:00Z",
      flags: ["year:2026", "topic:cn-corp-tax"],
      keywords: ["企业税收申报", "企业所得税申报", "税务申报", "A100000"],
      actions: ["view_source"],
      submission: {},
      review_status: "pending",
    },
    {
      // Edge case: missing code + unknown language + long title
      id: "raw-edge-nocode-unknown-lang",
      country: "PH",
      country_zh: "菲律宾",
      country_en: "Philippines",
      title: "Community Local Residency & Municipal Clearance Application Information Guide ".repeat(4).trim(),
      category: "public_service",
      kind: "guide",
      lang: "tl-PH-x-unknown",
      publisher: "Municipal Information Portal",
      url: "https://example.gov.ph/residency/clearance-guide",
      source: "example.gov.ph",
      checked: "2026-11-01T00:00:00Z",
      flags: ["year:2026", "no_code"],
      keywords: ["residency", "clearance", "municipal"],
      actions: ["view_source"],
      submission: {},
      review_status: "unreviewed",
    },
    {
      // Multi-language variant of US 1040 (Spanish)
      id: "raw-us-1040-2026-es",
      country: "US",
      country_zh: "美国",
      country_en: "United States",
      title: "Formulario 1040 Declaración de Impuestos sobre los Ingresos Personales (2026)",
      code: "1040",
      category: "tax",
      kind: "guide",
      lang: "es",
      publisher: "Internal Revenue Service",
      url: "https://www.irs.gov/es/forms-pubs/about-form-1040",
      source: "irs.gov",
      checked: "2026-12-10T00:00:00Z",
      flags: ["year:2026", "topic:us-1040"],
      keywords: ["1040", "impuestos", "declaración"],
      actions: ["view_source"],
      submission: {},
      review_status: "pending",
    },
    {
      // Japanese tax declaration record
      id: "raw-jp-tax-2026",
      country: "JP",
      country_zh: "日本",
      country_en: "Japan",
      title: "確定申告書（所得税及び復興特別所得税）2026",
      code: "JP-KAKUTEI-B",
      category: "tax",
      kind: "form_page",
      lang: "ja",
      publisher: "国税庁インデックス",
      url: "https://www.nta.go.jp/taxes/shiraberu/shinkoku/index.htm",
      source: "nta.go.jp",
      checked: "2026-12-12T00:00:00Z",
      flags: ["year:2026", "topic:jp-tax"],
      keywords: ["確定申告", "所得税", "日本税务"],
      actions: ["view_source"],
      submission: {},
      review_status: "pending",
    },
  ];
}

const COUNTRIES: readonly { code: string; zh: string; en: string; lang: string; origin: string; publisher: string }[] = [
  { code: "US", zh: "美国", en: "United States", lang: "en", origin: "usa.gov", publisher: "Federal Forms Index" },
  { code: "CN", zh: "中国", en: "China", lang: "zh-CN", origin: "gov.cn", publisher: "政务服务示例索引" },
  { code: "JP", zh: "日本", en: "Japan", lang: "ja", origin: "e-gov.go.jp", publisher: "デジタル庁インデックス" },
  { code: "ES", zh: "西班牙", en: "Spain", lang: "es", origin: "administracion.gob.es", publisher: "Portal de Administración" },
  { code: "GB", zh: "英国", en: "United Kingdom", lang: "en", origin: "gov.uk", publisher: "GOV.UK Forms Index" },
  { code: "CA", zh: "加拿大", en: "Canada", lang: "en", origin: "canada.ca", publisher: "Service Canada Index" },
  { code: "DE", zh: "德国", en: "Germany", lang: "de", origin: "bund.de", publisher: "Bundesportal Index" },
  { code: "SG", zh: "新加坡", en: "Singapore", lang: "en", origin: "gov.sg", publisher: "Singapore Gov Index" },
  { code: "AU", zh: "澳大利亚", en: "Australia", lang: "en", origin: "australia.gov.au", publisher: "Services Australia Index" },
  { code: "GLOBAL", zh: "通用", en: "Global", lang: "zh-CN", origin: "a2aform.org", publisher: "A2A Form Community" },
];

const CATEGORIES: readonly { key: string; zh: string; en: string; prefix: string }[] = [
  { key: "tax", zh: "税务申报", en: "Tax Filing", prefix: "TX" },
  { key: "visa", zh: "签证移民", en: "Visa & Immigration", prefix: "VS" },
  { key: "court", zh: "法院诉讼", en: "Court Filing", prefix: "CT" },
  { key: "hr", zh: "人事入职", en: "HR & Onboarding", prefix: "HR" },
  { key: "disclosure", zh: "财产与利益申报", en: "Asset Disclosure", prefix: "DS" },
  { key: "education", zh: "教育申请", en: "Education", prefix: "ED" },
  { key: "medical", zh: "医疗健康", en: "Medical & Health", prefix: "MD" },
  { key: "procurement", zh: "企业采购", en: "Procurement", prefix: "PR" },
  { key: "finance", zh: "财务报销", en: "Finance & Expense", prefix: "FN" },
  { key: "public_service", zh: "公共事务", en: "Public Service", prefix: "PS" },
];

const KINDS: readonly CatalogEntryKind[] = [
  "form_page",
  "guide",
  "file_entry",
  "directory",
  "template",
  "simulation",
];

/**
 * Generates deterministic synthetic JSONL lines (golden records first, followed by
 * synthetic multi-region/multi-year records up to `totalCount`).
 * Optionally injects `badLines` malformed/unsafe records to test error isolation.
 */
export function* generateSyntheticCatalogJsonl(options: {
  totalCount: number;
  includeGolden?: boolean;
  badLines?: number;
  sourceRevision?: string;
}): Generator<string> {
  const includeGolden = options.includeGolden ?? true;
  const badLines = options.badLines ?? 0;
  let emitted = 0;

  if (includeGolden) {
    for (const rec of buildGoldenRawRecords()) {
      if (emitted >= options.totalCount) return;
      yield JSON.stringify(rec);
      emitted += 1;
    }
  }

  for (let i = 0; i < badLines; i += 1) {
    if (i % 3 === 0) {
      yield "{malformed json line";
    } else if (i % 3 === 1) {
      yield JSON.stringify({
        id: `bad-url-${i}`,
        country: "US",
        title: "Unsafe internal link",
        category: "tax",
        kind: "form_page",
        lang: "en",
        url: "http://127.0.0.1:8080/internal-admin",
        source: "internal.local",
      });
    } else {
      yield JSON.stringify({
        id: `bad-missing-title-${i}`,
        country: "US",
        category: "tax",
        kind: "form_page",
        lang: "en",
        url: "https://example.org/missing-title",
        source: "example.org",
      });
    }
  }

  // Deterministic LCG for reproducible distribution across countries/categories/years
  let seed = 20261225;
  const nextInt = (mod: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % mod;
  };

  let idx = 1;
  while (emitted < options.totalCount) {
    const c = COUNTRIES[nextInt(COUNTRIES.length)]!;
    const cat = CATEGORIES[nextInt(CATEGORIES.length)]!;
    const kind = KINDS[nextInt(KINDS.length)]!;
    const yearRoll = nextInt(10);
    const year = yearRoll === 0 ? 2022 : yearRoll === 1 ? 2024 : yearRoll <= 4 ? 2025 : 2026;
    const isHist = year <= 2023;
    const omitCode = idx % 29 === 0;
    const code = omitCode ? undefined : `${cat.prefix}-${String(1000 + idx)}`;
    const id = `syn-${c.code.toLowerCase()}-${cat.key}-${idx}`;
    const lang = idx % 41 === 0 ? "xx-UNKNOWN" : c.lang;

    const record: RawCatalogJsonlRecord = {
      id,
      country: c.code,
      country_zh: c.zh,
      country_en: c.en,
      title: `${c.zh} ${cat.zh} ${code ?? "Notice"} (${year}) — ${c.en} ${cat.en}`,
      ...(code ? { code } : {}),
      category: cat.key,
      kind,
      lang,
      publisher: c.publisher,
      url: `https://${c.origin}/forms/${cat.key}/${id}`,
      source: c.origin,
      checked: `${year}-11-01T00:00:00Z`,
      flags: isHist ? [`year:${year}`, "historical"] : [`year:${year}`],
      keywords: [cat.zh, cat.en, c.zh, c.en, ...(code ? [code] : [])],
      actions: kind === "template" ? ["download_blank", "clone_local"] : ["view_source"],
      submission: {},
      review_status: isHist ? "historical" : "unreviewed",
    };

    yield JSON.stringify(record);
    emitted += 1;
    idx += 1;
  }
}
