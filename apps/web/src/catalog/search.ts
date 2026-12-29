import { resolveLocalizedText, type SupportedLocale } from "../i18n";
import type { CatalogEntryDetail, CatalogFilterState } from "./types";

/**
 * Normalizes form codes & tokens: NFKC full/half-width folding, lowercasing,
 * and removal of spaces/hyphens/underscores/punctuation so DS160 === DS-160 === ＤＳ－１６０.
 */
export function normalizeSearchToken(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_·・./\\()（）【】[\]「」《》,:;?!！？，。、]+/g, "");
}

interface IntentRule {
  triggers: string[];
  expandedTokens: string[];
}

const MULTILINGUAL_INTENT_RULES: IntentRule[] = [
  {
    triggers: ["去美国旅游", "赴美旅游", "visitingtheus", "米国へ観光", "viajaraeeuu", "我要办理美国旅游签证", "美国旅游签证", "美国签证", "美签", "非移民签证", "ustouristvisa", "usvisa", "ds160", "アメリカビザ", "visaestadosunidos"],
    expandedTokens: ["ds160", "usds160", "visa", "美国签证"],
  },
  {
    triggers: ["个人所得税1040", "美国报税", "美国个税", "报税", "form1040", "irs1040", "1040", "確定申告1040", "impuestos1040"],
    expandedTokens: ["1040", "us1040", "tax"],
  },
  {
    triggers: ["w4", "formw4", "预扣税", "员工预扣税", "withholding"],
    expandedTokens: ["w4", "usw4"],
  },
  {
    triggers: ["中国法院起诉状", "中国法院", "民间借贷", "民事起诉状", "法院起诉", "起诉状", "cncivilloan", "privatelending", "民事訴状", "civil loan complaint", "demanda civil"],
    expandedTokens: ["cncivilloan", "中国法院", "民间借贷", "court"],
  },
  {
    triggers: ["入职表怎么填", "startinganewjob", "empezaruntrabajo", "新员工入职", "员工入职表", "员工入职", "公司入职", "新人入职", "人事入职", "employeeonboarding", "onboarding", "入社手続き", "incorporacion"],
    expandedTokens: ["onboarding", "hronboard01", "新员工入职"],
  },
  {
    triggers: ["财产申报", "财产与利益申报", "利益冲突", "公职披露", "assetdisclosure", "financialdisclosure", "資産申告", "declaracionpatrimonial"],
    expandedTokens: ["assetinterestdisclosure", "compasset01", "财产申报", "disclosure"],
  },
  {
    triggers: ["安家补贴", "租房补贴", "relocation", "転居手当", "traslado"],
    expandedTokens: ["relocation", "hrreloc"],
  },
  {
    triggers: ["差旅报销", "出差报销", "travelexpense", "出張費精算", "gastosdeviaje"],
    expandedTokens: ["travelexpense", "fintravel01"],
  },
  {
    triggers: ["供应商准入", "供应商", "supplier", "取引先登録", "proveedores"],
    expandedTokens: ["supplier", "procsupplier01"],
  },
  {
    triggers: ["请假", "请假申请", "leaverequest", "休暇申請", "permiso"],
    expandedTokens: ["leave", "hrleave01"],
  },
  {
    triggers: ["设备领用", "电脑领用", "equipment", "備品申請", "equipo"],
    expandedTokens: ["device", "itdevice01"],
  },
  {
    triggers: ["活动报名", "eventregistration", "イベント参加登録", "eventos"],
    expandedTokens: ["event", "commevent01"],
  },
  {
    triggers: ["社团招新", "学生社团", "studentclub", "サークル入会"],
    expandedTokens: ["club", "educlub01"],
  },
  {
    triggers: ["志愿者", "volunteer", "ボランティア登録", "voluntariado"],
    expandedTokens: ["volunteer", "commvol01"],
  },
];

export function expandSearchTokens(rawQuery: string): string[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const fullNorm = normalizeSearchToken(trimmed);
  const tokens = new Set<string>();
  if (fullNorm) tokens.add(fullNorm);

  // Split whitespace words too
  for (const part of trimmed.normalize("NFKC").split(/\s+/)) {
    const p = normalizeSearchToken(part);
    if (p.length >= 2) tokens.add(p);
  }

  for (const rule of MULTILINGUAL_INTENT_RULES) {
    const matched = rule.triggers.some((tr) => {
      const nTr = normalizeSearchToken(tr);
      return fullNorm.includes(nTr) || nTr.includes(fullNorm);
    });
    if (matched) {
      for (const exp of rule.expandedTokens) {
        tokens.add(normalizeSearchToken(exp));
      }
    }
  }

  return Array.from(tokens);
}

function scoreItemMatch(
  item: CatalogEntryDetail,
  rawQuery: string,
  expandedTokens: string[],
  locale: SupportedLocale,
): number {
  const fullNorm = normalizeSearchToken(rawQuery);
  const codeNorm = item.code ? normalizeSearchToken(item.code) : "";
  const idNorm = normalizeSearchToken(item.id);
  const titleNorm = normalizeSearchToken(
    resolveLocalizedText(item.localizedTitles ?? item.title, locale).text,
  );
  const origNorm = normalizeSearchToken(item.originalTitle);
  const allLocalized = Object.values(item.localizedTitles ?? {})
    .filter((v): v is string => typeof v === "string")
    .map(normalizeSearchToken);
  const aliasesNorm = item.aliases.map(normalizeSearchToken);
  const purposeNorm = normalizeSearchToken(resolveLocalizedText(item.purpose, locale).text);

  let score = 0;

  // Exact normalized form code match (e.g. DS160 === DS-160, W4 === W-4, 1040)
  if (codeNorm && (codeNorm === fullNorm || expandedTokens.includes(codeNorm))) {
    score += 120;
  }
  if (idNorm === fullNorm || expandedTokens.includes(idNorm)) {
    score += 110;
  }
  if (codeNorm && fullNorm.length >= 2 && codeNorm.includes(fullNorm)) {
    score += 80;
  }
  if (titleNorm.includes(fullNorm) || origNorm.includes(fullNorm)) {
    score += 75;
  }
  if (allLocalized.some((t) => t.includes(fullNorm))) {
    score += 65;
  }
  if (aliasesNorm.some((a) => a === fullNorm || a.includes(fullNorm) || fullNorm.includes(a))) {
    score += 60;
  }

  // Expanded multilingual intent token matches
  for (const tok of expandedTokens) {
    if (tok.length < 2) continue;
    if (codeNorm === tok || idNorm === tok) score += 55;
    else if (aliasesNorm.some((a) => a === tok || a.includes(tok))) score += 35;
    else if (titleNorm.includes(tok) || origNorm.includes(tok)) score += 30;
    else if (purposeNorm.includes(tok)) score += 15;
    else if (normalizeSearchToken(item.category) === tok) score += 12;
  }

  if (score === 0) return 0;

  // EX-02 ranking invariant: current verified entries ALWAYS outrank historical/deprecated versions!
  if (item.reviewStatus === "historical" || item.isDeprecated) {
    score -= 90;
  } else if (item.reviewStatus === "verified") {
    score += 25;
  }
  if (item.kind === "simulation" || item.kind === "template" || item.kind === "official_instance") {
    score += 10;
  }
  return Math.max(score, 1);
}

export interface SearchFilterResult {
  allMatched: CatalogEntryDetail[];
  pageItems: CatalogEntryDetail[];
  total: number;
  cursor: number;
  nextCursor: number | null;
  prevCursor: number | null;
}

/**
 * Deterministic multi-dimensional filter, ranking, and stable cursor pagination (TH-001 & EX-02).
 */
export function searchAndFilterCatalog(
  items: readonly CatalogEntryDetail[],
  filter: CatalogFilterState,
  locale: SupportedLocale,
): SearchFilterResult {
  const yearNum = filter.year ? Number.parseInt(filter.year, 10) : NaN;
  const allowHistorical =
    filter.includeHistorical ||
    filter.reviewStatus === "historical" ||
    (!Number.isNaN(yearNum) && yearNum < 2025);

  let filtered = items.filter((item) => {
    // Never recommend historical/deprecated forms as current unless explicitly opted in (EX-02)
    if ((item.reviewStatus === "historical" || item.isDeprecated) && !allowHistorical) {
      return false;
    }
    // Strict jurisdiction filtering: switching region NEVER mixes non-applicable regional versions (TH-001)
    if (filter.country && item.country !== filter.country) {
      return false;
    }
    if (filter.category && item.category !== filter.category) {
      return false;
    }
    if (filter.lang && item.lang !== filter.lang) {
      return false;
    }
    if (!Number.isNaN(yearNum) && item.applicableYear !== yearNum) {
      return false;
    }
    if (filter.kind && item.kind !== filter.kind) {
      return false;
    }
    if (filter.reviewStatus && item.reviewStatus !== filter.reviewStatus) {
      return false;
    }
    if (filter.downloadable && !item.allowedActions.includes("download_blank")) {
      return false;
    }
    if (filter.simulatable && !item.allowedActions.includes("simulate")) {
      return false;
    }
    return true;
  });

  const q = filter.q.trim();
  if (q) {
    const expanded = expandSearchTokens(q);
    const scored = filtered
      .map((item) => ({ item, score: scoreItemMatch(item, q, expanded, locale) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const histA = a.item.reviewStatus === "historical" || a.item.isDeprecated ? 1 : 0;
        const histB = b.item.reviewStatus === "historical" || b.item.isDeprecated ? 1 : 0;
        if (histA !== histB) return histA - histB;
        return b.item.updatedAt.localeCompare(a.item.updatedAt);
      });
    filtered = scored.map((s) => s.item);
  } else {
    filtered = [...filtered].sort((a, b) => {
      const histA = a.reviewStatus === "historical" || a.isDeprecated ? 1 : 0;
      const histB = b.reviewStatus === "historical" || b.isDeprecated ? 1 : 0;
      if (histA !== histB) return histA - histB;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  const total = filtered.length;
  const pageSize = Math.max(1, Math.min(filter.pageSize || 8, 50));
  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const requestedPage = Math.floor((filter.cursor || 0) / pageSize);
  const safeCursor = Math.max(0, Math.min(requestedPage, lastPage)) * pageSize;
  const pageItems = filtered.slice(safeCursor, safeCursor + pageSize);
  const nextCursor = safeCursor + pageSize < total ? safeCursor + pageSize : null;
  const prevCursor = safeCursor > 0 ? Math.max(0, safeCursor - pageSize) : null;

  return {
    allMatched: filtered,
    pageItems,
    total,
    cursor: safeCursor,
    nextCursor,
    prevCursor,
  };
}

export interface SearchSuggestion {
  id: string;
  label: string;
  code?: string;
  country: string;
  kind: CatalogEntryDetail["kind"];
}

export function buildSearchSuggestions(
  items: readonly CatalogEntryDetail[],
  query: string,
  locale: SupportedLocale,
  maxCount = 6,
): SearchSuggestion[] {
  const q = query.trim();
  if (!q) return [];
  const res = searchAndFilterCatalog(
    items,
    {
      q,
      country: "",
      category: "",
      lang: "",
      year: "",
      kind: "",
      reviewStatus: "",
      downloadable: false,
      simulatable: false,
      includeHistorical: false,
      pageSize: maxCount,
      cursor: 0,
    },
    locale,
  );
  return res.pageItems.map((item) => ({
    id: item.id,
    label: resolveLocalizedText(item.localizedTitles ?? item.title, locale).text,
    code: item.code,
    country: item.country,
    kind: item.kind,
  }));
}
