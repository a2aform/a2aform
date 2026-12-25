/**
 * Deterministic 20,000+ synthetic catalog dataset generator & streaming cursor index
 * for EX-01, EX-02, TH-001, and local performance benchmarks.
 * Uses strictly fictional entries; never loads real unreviewed scrapes or PII.
 */
import type {
  CatalogEntryKind,
  CatalogResourceItem,
  CatalogSearchQuery,
  CatalogSearchResponse,
} from "../../../packages/contracts/src/index.ts";

export interface QuarantinedSeedRow {
  readonly rawId: string;
  readonly country: string;
  readonly title: string;
  readonly code?: string;
  readonly category: string;
  readonly kind: CatalogEntryKind;
  readonly lang: string;
  readonly applicableYear?: number;
  readonly sourceUrl?: string;
  readonly sourceOrigin: string;
  readonly reviewStatus: "unreviewed" | "pending" | "verified" | "rejected" | "revoked" | "historical";
  readonly licenseGranted: boolean;
  readonly malformed?: boolean;
}

export function normalizeQueryToken(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_./·•]+/g, "");
}

const COUNTRIES = [
  { code: "US", zh: "美国", en: "United States", lang: "en" },
  { code: "CN", zh: "中国", en: "China", lang: "zh-CN" },
  { code: "JP", zh: "日本", en: "Japan", lang: "ja" },
  { code: "ES", zh: "西班牙", en: "Spain", lang: "es" },
  { code: "DE", zh: "德国", en: "Germany", lang: "en" },
  { code: "GB", zh: "英国", en: "United Kingdom", lang: "en" },
  { code: "SG", zh: "新加坡", en: "Singapore", lang: "en" },
  { code: "GLOBAL", zh: "通用", en: "Global", lang: "zh-CN" },
] as const;

const CATEGORIES = [
  "visa",
  "tax",
  "court",
  "disclosure",
  "hr",
  "education",
  "medical",
  "procurement",
  "finance",
  "community",
] as const;

const YEARS = [2026, 2025, 2024, 2023, 2022] as const;

/**
 * Generates curated anchor items (DS-160 form_page vs guide, W-4 current vs historical,
 * 1040, onboarding reusable template, index-only restricted entry) plus deterministic
 * synthetic items up to `totalCount` (default 20,000) without copying strings unnecessarily.
 */
export function buildAnchorCatalogItems(): CatalogResourceItem[] {
  const now = "2026-12-25T00:00:00.000Z";
  return [
    {
      id: "us-ds160-form",
      title: "DS-160 Online Nonimmigrant Visa Application",
      localizedTitles: {
        "zh-CN": "美国 DS-160 非移民签证在线申请表（原站表单页）",
        en: "DS-160 Online Nonimmigrant Visa Application",
        ja: "米国 DS-160 非移民ビザ申請フォーム",
        es: "Solicitud en línea de visa de no inmigrante DS-160",
      },
      code: "DS-160",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "visa",
      kind: "form_page",
      lang: "en",
      applicableYear: 2026,
      publisher: "U.S. Department of State (Source Index)",
      sourceUrl: "https://ceac.state.gov/genniv/",
      sourceOrigin: "ceac.state.gov",
      version: "2026.1",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-ds160-guide",
      title: "DS-160 Filing Instructions & Photo Guide",
      localizedTitles: {
        "zh-CN": "美国 DS-160 填报说明与材料指南",
        en: "DS-160 Filing Instructions & Photo Guide",
        ja: "DS-160 記入ガイド",
        es: "Guía de llenado del DS-160",
      },
      code: "DS-160",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "visa",
      kind: "guide",
      lang: "en",
      applicableYear: 2026,
      publisher: "U.S. Department of State (Source Index)",
      sourceUrl: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/forms/ds-160-online-nonimmigrant-visa-application.html",
      sourceOrigin: "travel.state.gov",
      version: "2026.1",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-w4-2026",
      title: "Form W-4 Employee's Withholding Certificate (2026)",
      localizedTitles: {
        "zh-CN": "美国 IRS W-4 预扣税证明（2026 现行版）",
        en: "Form W-4 Employee's Withholding Certificate (2026)",
        ja: "米国 Form W-4 源泉徴収証明書（2026年版）",
        es: "Formulario W-4 Certificado de Retención (2026)",
      },
      code: "W-4",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "tax",
      kind: "file_entry",
      lang: "en",
      applicableYear: 2026,
      publisher: "Internal Revenue Service (Source Index)",
      sourceUrl: "https://www.irs.gov/pub/irs-pdf/fw4.pdf",
      sourceOrigin: "irs.gov",
      version: "2026.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-w4-2021-historical",
      title: "Form W-4 Employee's Withholding Certificate (2021 Historical)",
      localizedTitles: {
        "zh-CN": "美国 IRS W-4 预扣税证明（2021 历史旧版）",
        en: "Form W-4 Employee's Withholding Certificate (2021 Historical)",
        ja: "米国 Form W-4（2021年旧版）",
        es: "Formulario W-4 (2021 Histórico)",
      },
      code: "W-4",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "tax",
      kind: "file_entry",
      lang: "en",
      applicableYear: 2021,
      publisher: "Internal Revenue Service (Historical Archive)",
      sourceUrl: "https://www.irs.gov/pub/irs-prior/fw4--2021.pdf",
      sourceOrigin: "irs.gov",
      version: "2021.0",
      reviewStatus: "historical",
      officialAffiliation: false,
      license: {
        reusePolicy: "index_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: false,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "onboarding",
      title: "新员工入职",
      localizedTitles: {
        "zh-CN": "新员工入职",
        en: "Employee Onboarding",
        ja: "入社手続き",
        es: "Incorporación de personal",
      },
      code: "HR-ONBOARD-01",
      country: "GLOBAL",
      countryZh: "通用",
      countryEn: "Global",
      category: "hr",
      kind: "template",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "A2A Form Community (Self-Authored Evidenced)",
      sourceOrigin: "a2aform.org",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        spdxId: "Apache-2.0",
        attribution: "A2A Form Open Template Authors",
        reusePolicy: "blank_redistributable",
        indexAllowed: true,
        redistributeOriginalAllowed: true,
        templateReuseAllowed: true,
        derivativeAllowed: true,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["download_blank", "clone_local", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "us-1040",
      title: "Form 1040 Individual Income Tax Return Checklist",
      localizedTitles: {
        "zh-CN": "美国 IRS Form 1040 个人所得税申报材料演练",
        en: "Form 1040 Individual Income Tax Return Checklist",
        ja: "Form 1040 書類の整理",
        es: "Documentos para el Formulario 1040",
      },
      code: "1040",
      country: "US",
      countryZh: "美国",
      countryEn: "United States",
      category: "tax",
      kind: "simulation",
      lang: "en",
      applicableYear: 2025,
      publisher: "Internal Revenue Service (Source Index)",
      sourceUrl: "https://www.irs.gov/forms-pubs/about-form-1040",
      sourceOrigin: "irs.gov",
      version: "2025.1",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "cn-civil-loan",
      title: "民事起诉状 · 民间借贷（示范文本演练）",
      localizedTitles: {
        "zh-CN": "民事起诉状 · 民间借贷（示范文本演练）",
        en: "Civil Complaint Practice (Private Lending)",
        ja: "民事訴状の準備（個人間の貸借）",
        es: "Preparación de demanda civil por préstamo",
      },
      code: "CN-CIVIL-LOAN",
      country: "CN",
      countryZh: "中国",
      countryEn: "China",
      category: "court",
      kind: "simulation",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "Supreme People's Court Template Index",
      sourceUrl: "https://zxfw.court.gov.cn/zxfw-statics/qsz/mjjdjf.pdf",
      sourceOrigin: "zxfw.court.gov.cn",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
    {
      id: "asset-interest-disclosure",
      title: "财产与利益申报（公职合规演练）",
      localizedTitles: {
        "zh-CN": "财产与利益申报（公职合规演练）",
        en: "Asset & Interest Disclosure Practice",
        ja: "資産・利益申告練習",
        es: "Práctica de declaración de bienes e intereses",
      },
      code: "COMP-ASSET-01",
      country: "GLOBAL",
      countryZh: "通用",
      countryEn: "Global",
      category: "disclosure",
      kind: "simulation",
      lang: "zh-CN",
      applicableYear: 2026,
      publisher: "A2A Form Compliance Practice Index",
      sourceUrl: "https://ethics.example.org/disclosure-guidance",
      sourceOrigin: "ethics.example.org",
      version: "1.0.0",
      reviewStatus: "verified",
      officialAffiliation: false,
      license: {
        reusePolicy: "practice_only",
        indexAllowed: true,
        redistributeOriginalAllowed: false,
        templateReuseAllowed: false,
        derivativeAllowed: false,
        translationAllowed: true,
        officialIntakeAuthorized: false,
      },
      allowedActions: ["view_source", "simulate", "ai_assist"],
      checkedAt: now,
      updatedAt: now,
    },
  ];
}

/**
 * Compact indexed store supporting 20,000+ synthetic records with cursor pagination
 * that materializes ONLY the requested page slice rather than cloning the full corpus.
 */
export class ScalableSyntheticCatalogIndex {
  private readonly anchors: CatalogResourceItem[];
  private readonly syntheticTotal: number;
  private readonly revokedIds = new Set<string>();
  private readonly extraPublished = new Map<string, CatalogResourceItem>();
  private readonly quarantinedRows = new Map<string, QuarantinedSeedRow>();
  private indexGeneration = 1;

  constructor(syntheticTotal = 20_000) {
    this.anchors = buildAnchorCatalogItems();
    this.syntheticTotal = syntheticTotal;
  }

  get totalPublicCount(): number {
    return this.anchors.length + this.syntheticTotal + this.extraPublished.size - this.revokedIds.size;
  }

  get quarantineCount(): number {
    return this.quarantinedRows.size;
  }

  /**
   * Idempotent quarantine-only seed import (EX-01).
   * Raw rows NEVER enter the public index directly; malformed/unlicensed/unreviewed rows stay isolated.
   */
  importSeedBatchToQuarantine(rows: readonly QuarantinedSeedRow[]): {
    imported: number;
    deduplicated: number;
    rejectedMalformed: number;
    quarantineTotal: number;
    publicCountBefore: number;
    publicCountAfter: number;
  } {
    const publicCountBefore = this.totalPublicCount;
    let imported = 0;
    let deduplicated = 0;
    let rejectedMalformed = 0;

    for (const row of rows) {
      if (row.malformed || !row.rawId || !row.title.trim()) {
        rejectedMalformed += 1;
        continue;
      }
      if (this.quarantinedRows.has(row.rawId)) {
        deduplicated += 1;
        continue;
      }
      // Enforce EX-01 invariant: seed import ONLY enters quarantine, never public index.
      this.quarantinedRows.set(row.rawId, {
        ...row,
        reviewStatus: row.reviewStatus === "verified" ? "pending" : row.reviewStatus,
      });
      imported += 1;
    }

    return {
      imported,
      deduplicated,
      rejectedMalformed,
      quarantineTotal: this.quarantinedRows.size,
      publicCountBefore,
      publicCountAfter: this.totalPublicCount,
    };
  }

  getQuarantinedRow(rawId: string): QuarantinedSeedRow | undefined {
    return this.quarantinedRows.get(rawId);
  }

  addPublishedItem(item: CatalogResourceItem): void {
    this.extraPublished.set(item.id, structuredClone(item));
    this.revokedIds.delete(item.id);
    this.indexGeneration += 1;
  }

  revokeItem(id: string): void {
    this.revokedIds.add(id);
    this.indexGeneration += 1;
  }

  isRevoked(id: string): boolean {
    return this.revokedIds.has(id);
  }

  materializeSyntheticRecord(index: number): CatalogResourceItem {
    const c = COUNTRIES[index % COUNTRIES.length]!;
    const cat = CATEGORIES[Math.floor(index / COUNTRIES.length) % CATEGORIES.length]!;
    const year = YEARS[Math.floor(index / (COUNTRIES.length * CATEGORIES.length)) % YEARS.length]!;
    const isHistorical = year <= 2023;
    const isRedistributable = index % 5 === 0 && !isHistorical;
    const kind: CatalogEntryKind = isRedistributable
      ? "template"
      : index % 3 === 0
        ? "guide"
        : "form_page";
    const padded = String(index + 1).padStart(5, "0");
    const code = `${c.code}-${cat.slice(0, 3).toUpperCase()}-${padded}`;
    return {
      id: `syn_${padded}`,
      title: `${c.en} ${cat.toUpperCase()} Form ${code} (${year})`,
      localizedTitles: {
        "zh-CN": `${c.zh} ${cat} 合成表单 ${code} (${year})`,
        en: `${c.en} ${cat.toUpperCase()} Form ${code} (${year})`,
        ja: `${c.en} ${cat} フォーム ${code} (${year})`,
        es: `Formulario ${code} ${cat} (${year})`,
      },
      code,
      country: c.code,
      countryZh: c.zh,
      countryEn: c.en,
      category: cat,
      kind,
      lang: c.lang,
      applicableYear: year,
      publisher: isRedistributable ? "A2A Form Community" : `${c.en} Public Registry (Index)`,
      sourceUrl: `https://forms.${c.code.toLowerCase()}.example.org/${cat}/${padded}`,
      sourceOrigin: isRedistributable ? "a2aform.org" : `forms.${c.code.toLowerCase()}.example.org`,
      version: `${year}.1`,
      reviewStatus: isHistorical ? "historical" : "verified",
      officialAffiliation: false,
      license: isRedistributable
        ? {
            spdxId: "Apache-2.0",
            attribution: "A2A Form Open Template Authors",
            reusePolicy: "blank_redistributable",
            indexAllowed: true,
            redistributeOriginalAllowed: true,
            templateReuseAllowed: true,
            derivativeAllowed: true,
            translationAllowed: true,
            officialIntakeAuthorized: false,
          }
        : {
            reusePolicy: "index_only",
            indexAllowed: true,
            redistributeOriginalAllowed: false,
            templateReuseAllowed: false,
            derivativeAllowed: false,
            translationAllowed: false,
            officialIntakeAuthorized: false,
          },
      allowedActions: isRedistributable
        ? ["download_blank", "clone_local", "simulate", "ai_assist"]
        : ["view_source"],
      checkedAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };
  }

  getItemById(id: string): CatalogResourceItem | null {
    if (this.revokedIds.has(id)) return null;
    const extra = this.extraPublished.get(id);
    if (extra) return structuredClone(extra);
    const anchor = this.anchors.find((a) => a.id === id);
    if (anchor) return structuredClone(anchor);
    const match = /^syn_(\d{5})$/.exec(id);
    if (match?.[1]) {
      const idx = Number.parseInt(match[1], 10) - 1;
      if (idx >= 0 && idx < this.syntheticTotal) {
        return this.materializeSyntheticRecord(idx);
      }
    }
    return null;
  }

  /**
   * Streams matching items up to `limit` starting at cursor offset without materializing
   * all 20,000 synthetic objects in memory. Verified (current) items rank ahead of historical ones.
   */
  search(
    query: CatalogSearchQuery & { includeHistorical?: boolean; ifNoneMatch?: string } = {},
  ): CatalogSearchResponse & { notModified?: boolean; scannedCount: number } {
    const etag = `W/"catalog-g${this.indexGeneration}-n${this.totalPublicCount}"`;
    if (query.ifNoneMatch && query.ifNoneMatch === etag) {
      return {
        items: [],
        indexVersion: `v${this.indexGeneration}`,
        etag,
        notModified: true,
        scannedCount: 0,
      };
    }

    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const startOffset = query.cursor ? Math.max(0, Number.parseInt(query.cursor, 10) || 0) : 0;
    const qNorm = query.q ? normalizeQueryToken(query.q) : "";
    const includeHistorical = query.includeHistorical ?? Boolean(query.year);

    const matchesItem = (item: CatalogResourceItem): boolean => {
      if (this.revokedIds.has(item.id)) return false;
      if (!includeHistorical && item.reviewStatus === "historical") return false;
      if (query.country && item.country !== query.country) return false;
      if (query.category && item.category !== query.category) return false;
      if (query.lang && item.lang !== query.lang) return false;
      if (query.kind && item.kind !== query.kind) return false;
      if (query.year !== undefined && item.applicableYear !== query.year) return false;
      if (query.downloadable && !item.allowedActions.includes("download_blank")) return false;
      if (query.simulatable && !item.allowedActions.includes("simulate")) return false;
      if (qNorm) {
        const hay = [
          item.id,
          item.code ?? "",
          item.title,
          item.countryZh ?? "",
          item.countryEn ?? "",
          ...Object.values(item.localizedTitles ?? {}),
        ];
        if (!hay.some((v) => v && normalizeQueryToken(String(v)).includes(qNorm))) {
          return false;
        }
      }
      return true;
    };

    const page: CatalogResourceItem[] = [];
    let matchedSeen = 0;
    let hasMore = false;
    let scannedCount = 0;

    const consider = (item: CatalogResourceItem): boolean => {
      scannedCount += 1;
      if (!matchesItem(item)) return false;
      if (matchedSeen < startOffset) {
        matchedSeen += 1;
        return false;
      }
      if (page.length < limit) {
        page.push(item);
        matchedSeen += 1;
        return false;
      }
      hasMore = true;
      return true; // stop scanning early once we know nextCursor exists!
    };

    // 1. Anchors & extra published (verified before historical)
    const curated = [...this.extraPublished.values(), ...this.anchors].sort((a, b) => {
      if (a.reviewStatus === b.reviewStatus) return 0;
      return a.reviewStatus === "verified" ? -1 : 1;
    });
    for (const item of curated) {
      if (consider(structuredClone(item))) break;
    }

    // 2. Streaming scan over 20,000+ synthetic records without building an array of 20,000 objects
    if (!hasMore) {
      for (let i = 0; i < this.syntheticTotal; i++) {
        // Fast pre-filter by deterministic modulus BEFORE allocating full object!
        const c = COUNTRIES[i % COUNTRIES.length]!;
        if (query.country && c.code !== query.country) continue;
        if (query.lang && c.lang !== query.lang) continue;
        const cat = CATEGORIES[Math.floor(i / COUNTRIES.length) % CATEGORIES.length]!;
        if (query.category && cat !== query.category) continue;
        const year = YEARS[Math.floor(i / (COUNTRIES.length * CATEGORIES.length)) % YEARS.length]!;
        if (query.year !== undefined && year !== query.year) continue;
        if (!includeHistorical && year <= 2023) continue;
        if (query.downloadable && !(i % 5 === 0 && year > 2023)) continue;

        const item = this.materializeSyntheticRecord(i);
        if (consider(item)) break;
      }
    }

    return {
      items: page,
      ...(hasMore ? { nextCursor: String(startOffset + page.length) } : {}),
      indexVersion: `v${this.indexGeneration}`,
      etag,
      scannedCount,
    };
  }
}
