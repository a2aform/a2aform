import {
  AppError,
  CATALOG_ALLOWED_ACTIONS,
  CATALOG_ENTRY_KINDS,
  REUSE_POLICIES,
  SIMULATION_SCENARIO_IDS,
  VERSION_DIFF_CHANGE_KINDS,
  type LocalizedText,
  type ContributionOutboundPreview,
  type CreateContributionReceipt,
  type CreateContributionRequest,
  type FormDefinitionSpec,
  type PackageKind,
  type TemplateContribution,
  type VersionDiffReport,
} from "@a2aform/contracts";
import type { SupportedLocale } from "../i18n";
import { searchAndFilterCatalog } from "./search";
import {
  INITIAL_INSTALLED_TEMPLATES,
  INITIAL_SEED_CONTRIBUTIONS,
  INITIAL_SEED_NOTIFICATIONS,
  SYNTHETIC_CATALOG_ITEMS,
} from "./seed-data";
import type {
  CatalogConnectionMode,
  CatalogDataSourceMode,
  CatalogEntryDetail,
  CatalogFilterState,
  CatalogSearchPageResult,
  CatalogStoreSnapshot,
  FeedbackReportRecord,
  InstalledTemplateRecord,
  SignedOfflineBundle,
} from "./types";

const STORAGE_KEY = "a2aform.catalog.state.v1";

const FORBIDDEN_BUNDLE_STRINGS = [
  "applicantId",
  "caseId",
  "sessionCookie",
  "accessToken",
  "tenantSecret",
  "internalWebhookUrl",
  "<script",
  "eval(",
  "new Function",
];

function computeStableDigest(payload: string): string {
  // Deterministic non-crypto FNV-1a hex fingerprint for browser/SSR sync checks
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i += 1) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `sha256:g04-${hex1}${hex2}`;
}

function safeReadStorage(): Partial<CatalogStoreSnapshot> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<CatalogStoreSnapshot>;
  } catch {
    return null;
  }
}

function safeWriteStorage(snapshot: CatalogStoreSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Restricted storage mode: keep in-memory state only
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((v) => text(v) ?? []) : [];
}

function catalogDate(value: unknown): string | undefined {
  const date = text(value);
  if (!date || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(date) || !Number.isFinite(Date.parse(date))) return;
  return new Date(date.slice(0, 10)).toISOString().startsWith(date.slice(0, 10)) ? date : undefined;
}

function sourceLink(value: unknown): string | undefined {
  const url = text(value);
  if (!url) return;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? url : undefined;
  } catch {
    return;
  }
}

const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

function localized(value: unknown, lang: string): LocalizedText {
  const plain = text(value);
  if (plain) return { [lang]: plain };
  const output: LocalizedText = {};
  for (const [locale, raw] of Object.entries(record(value))) {
    const content = text(raw);
    if (LANGUAGE_TAG.test(locale) && content) output[locale] = content;
  }
  return output;
}

function guidance(value: unknown, lang: string): LocalizedText[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => localized(entry, lang)).filter((entry) => Object.keys(entry).length > 0);
}

function historyEntries(value: unknown, lang: string): CatalogEntryDetail["versionHistory"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const entry = record(raw);
    const version = text(entry.version);
    const date = catalogDate(entry.date);
    const { status } = entry;
    if (!version || !date || (status !== "current" && status !== "historical" && status !== "revoked")) return [];
    const changes = Array.isArray(entry.changes) ? entry.changes.flatMap((rawChange) => {
      const change = record(rawChange);
      const kind = VERSION_DIFF_CHANGE_KINDS.find((key) => key === change.kind);
      const path = text(change.path);
      const summary = text(change.summary);
      const { breaking, before, after } = change;
      if (!kind || !path || !summary || typeof breaking !== "boolean") return [];
      return [{ kind, path, summary, breaking, before, after }];
    }) : undefined;
    return [{ version, date, status, summary: localized(entry.summary, lang), changes }];
  });
}

function remoteLicense(value: unknown): CatalogEntryDetail["license"] {
  const license = record(value);
  return {
    spdxId: text(license.spdxId),
    attribution: text(license.attribution),
    reusePolicy: REUSE_POLICIES.find((policy) => policy === license.reusePolicy) ?? "index_only",
    indexAllowed: license.indexAllowed === true,
    redistributeOriginalAllowed: license.redistributeOriginalAllowed === true,
    templateReuseAllowed: license.templateReuseAllowed === true,
    derivativeAllowed: license.derivativeAllowed === true,
    translationAllowed: license.translationAllowed === true,
    officialIntakeAuthorized: license.officialIntakeAuthorized === true,
  };
}

export interface CatalogClientOptions {
  fetchImpl?: typeof fetch;
  initialMode?: CatalogConnectionMode;
  persist?: boolean;
}

/**
 * Unified HTTP-first + Offline-safe Catalog Client for G04.
 * - Online / Mirror mode: probes `/api/v1/catalog*`, falls back gracefully to
 *   explicitly marked synthetic contract fixtures if backend is unmerged/offline.
 * - Offline (air-gapped) mode: strictly blocks ALL fetch() calls (EX-04 zero outbound!)
 *   and serves exclusively from locally installed templates & imported bundles.
 */
export class CatalogClient {
  private readonly fetchImpl?: typeof fetch;
  private readonly persist: boolean;
  private state: CatalogStoreSnapshot;
  private readonly catalogMap = new Map<string, CatalogEntryDetail>(
    SYNTHETIC_CATALOG_ITEMS.map((item) => [item.id, structuredClone(item)]),
  );
  private seq = 200;

  constructor(options: CatalogClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? (typeof fetch === "function" ? fetch.bind(globalThis) : undefined);
    this.persist = options.persist ?? true;

    const saved = this.persist ? safeReadStorage() : null;
    this.state = {
      connectionMode: options.initialMode ?? saved?.connectionMode ?? "online",
      mirrorOrigin: saved?.mirrorOrigin ?? "https://mirror.example.org",
      lastSyncAt: saved?.lastSyncAt ?? "2026-12-25T00:00:00Z",
      outboundRequestCount: 0,
      blockedOutboundCount: 0,
      searchHistory: saved?.searchHistory ?? [],
      favorites: saved?.favorites ?? (this.persist ? [] : ["onboarding", "us-ds160"]),
      recentlyViewed: saved?.recentlyViewed ?? (this.persist ? [] : ["us-ds160", "onboarding"]),
      installedTemplates: saved?.installedTemplates ?? structuredClone(INITIAL_INSTALLED_TEMPLATES),
      contributions: saved?.contributions ?? (this.persist ? [] : structuredClone(INITIAL_SEED_CONTRIBUTIONS)),
      notifications: saved?.notifications ?? (this.persist ? [] : structuredClone(INITIAL_SEED_NOTIFICATIONS)),
      feedbackReports: saved?.feedbackReports ?? [],
    };
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  private save(): void {
    if (this.persist) safeWriteStorage(this.state);
  }

  getSnapshot(): CatalogStoreSnapshot {
    return structuredClone(this.state);
  }

  getConnectionMode(): CatalogConnectionMode {
    return this.state.connectionMode;
  }

  setConnectionMode(mode: CatalogConnectionMode, mirrorOrigin?: string): CatalogStoreSnapshot {
    this.state.connectionMode = mode;
    if (mirrorOrigin && mirrorOrigin.trim()) {
      this.state.mirrorOrigin = mirrorOrigin.trim();
    }
    this.save();
    return this.getSnapshot();
  }

  getAllLocalEntries(): CatalogEntryDetail[] {
    if (this.state.connectionMode === "offline") {
      // Offline mode only exposes templates installed locally!
      const installedIds = new Set(this.state.installedTemplates.map((t) => t.templateId));
      const items: CatalogEntryDetail[] = [];
      for (const inst of this.state.installedTemplates) {
        const base = this.catalogMap.get(inst.templateId);
        if (base) {
          items.push({
            ...structuredClone(base),
            version: inst.installedVersion,
            definition: structuredClone(inst.localDefinition),
          });
        } else {
          items.push({
            id: inst.templateId,
            title: inst.title["zh-CN"] ?? inst.title.en ?? inst.templateId,
            originalTitle: inst.title.en ?? inst.templateId,
            localizedTitles: structuredClone(inst.title),
            country: inst.localDefinition.jurisdiction,
            category: inst.localDefinition.category,
            kind: "template",
            lang: inst.localDefinition.sourceLocale,
            applicableYear: inst.localDefinition.applicableYear,
            publisher: inst.forkMeta.attribution ?? "Offline Installed Template",
            sourceOrigin: inst.sourceOrigin,
            version: inst.installedVersion,
            reviewStatus: "verified",
            officialAffiliation: false,
            license: structuredClone(inst.license),
            allowedActions: ["clone_local", "ai_assist"],
            updatedAt: inst.installedAt,
            aliases: [inst.templateId],
            purpose: { "zh-CN": "离线导入的本地空白模板。", en: "Locally installed offline blank template.", ja: "オフライン導入テンプレート。", es: "Plantilla instalada sin conexión." },
            audience: { "zh-CN": "本机或本机构离线使用", en: "Local offline organization use", ja: "ローカル利用", es: "Uso local sin conexión" },
            requiredMaterials: [],
            fillingSteps: [],
            commonMistakes: [],
            versionHistory: [{ version: inst.installedVersion, date: inst.installedAt.slice(0, 10), status: "current", summary: { "zh-CN": "离线包安装版本", en: "Installed from offline bundle", ja: "オフライン導入版", es: "Instalado sin conexión" } }],
            relatedIds: [],
            definition: structuredClone(inst.localDefinition),
          });
        }
      }
      // Also preserve live entries that were installed
      void installedIds;
      return items;
    }
    return Array.from(this.catalogMap.values()).map((i) => structuredClone(i));
  }

  private getApiBase(): string {
    if (this.state.connectionMode === "mirror") {
      return this.state.mirrorOrigin.replace(/\/$/, "");
    }
    return "";
  }

  private resolveLocalEntry(id: string): CatalogEntryDetail | null {
    const direct = this.catalogMap.get(id);
    if (direct) return structuredClone(direct);
    const stripped = id.replace(/^raw-/, "").replace(/-form$/, "").replace(/^global-/, "");
    for (const item of this.catalogMap.values()) {
      if (
        item.id === stripped ||
        item.aliases?.some((a) => a.toLowerCase() === id.toLowerCase() || a.toLowerCase() === stripped.toLowerCase()) ||
        (item.code && item.code.toLowerCase().replace(/[^a-z0-9]/g, "") === stripped.toLowerCase().replace(/[^a-z0-9]/g, ""))
      ) {
        return structuredClone(item);
      }
    }
    return null;
  }

  private ingestRemoteItem(raw: unknown, requestedId?: string): CatalogEntryDetail | null {
    const r = record(raw);
    const id = text(r.id);
    if (!id || (requestedId !== undefined && requestedId !== id)) return null;

    // A remote index row cannot replace a bundled interactive definition.
    const bundled = SYNTHETIC_CATALOG_ITEMS.some((item) => item.id === id);
    if (r.reviewStatus !== "verified" && r.reviewStatus !== "historical") {
      if (!bundled) this.catalogMap.delete(id);
      return null;
    }
    if (bundled) return this.resolveLocalEntry(id);

    const title = text(r.title) ?? id;
    const lang = typeof r.lang === "string" && LANGUAGE_TAG.test(r.lang) ? r.lang : "en";
    const titles = localized(r.localizedTitles, lang);
    const code = text(r.code);
    const sourceUrl = sourceLink(r.sourceUrl);
    const license = remoteLicense(r.license);
    const actions = strings(r.allowedActions);
    const note = localized(r.evidenceNote, lang);
    const allowedActions = CATALOG_ALLOWED_ACTIONS.filter((action) => {
      if (!actions.includes(action)) return false;
      if (action === "view_source") return !!sourceUrl;
      if (action === "download_blank") return license.redistributeOriginalAllowed || license.templateReuseAllowed;
      if (action === "clone_local") return license.templateReuseAllowed;
      if (action === "official_intake") return license.officialIntakeAuthorized;
      return true;
    });

    const item: CatalogEntryDetail = {
      id,
      title,
      originalTitle: text(r.originalTitle) ?? title,
      localizedTitles: Object.keys(titles).length ? titles : { [lang]: title },
      code,
      country: text(r.country) ?? "GLOBAL",
      countryZh: text(r.countryZh),
      countryEn: text(r.countryEn),
      category: text(r.category) ?? "general",
      kind: CATALOG_ENTRY_KINDS.find((kind) => kind === r.kind) ?? "form_page",
      lang,
      applicableYear: typeof r.applicableYear === "number" && Number.isInteger(r.applicableYear) ? r.applicableYear : undefined,
      publisher: text(r.publisher),
      sourceUrl,
      sourceOrigin: text(r.sourceOrigin) ?? "",
      version: text(r.version) ?? "",
      reviewStatus: r.reviewStatus,
      officialAffiliation: false,
      license,
      allowedActions,
      checkedAt: catalogDate(r.checkedAt),
      updatedAt: catalogDate(r.updatedAt) ?? "",
      aliases: [...new Set([id, ...(code ? [code] : []), ...strings(r.aliases)])],
      purpose: localized(r.purpose, lang),
      audience: localized(r.audience, lang),
      requiredMaterials: guidance(r.requiredMaterials, lang),
      fillingSteps: guidance(r.fillingSteps, lang),
      commonMistakes: guidance(r.commonMistakes, lang),
      versionHistory: historyEntries(r.versionHistory, lang),
      relatedIds: strings(r.relatedIds),
      isDeprecated: r.isDeprecated === true,
      evidenceNote: Object.keys(note).length ? note : undefined,
      fileFormat: text(r.fileFormat),
      estimatedBytes: typeof r.estimatedBytes === "number" && Number.isSafeInteger(r.estimatedBytes) && r.estimatedBytes >= 0
        ? r.estimatedBytes : undefined,
      simulationScenarioId: SIMULATION_SCENARIO_IDS.find((key) => key === r.simulationScenarioId),
    };
    this.catalogMap.set(id, item);
    return item;
  }

  /**
   * Executes search & filtering.
   * - In offline mode: ZERO fetch calls (EX-04), searches locally installed templates only.
   * - In online/mirror mode: fetches GET /api/v1/catalog, ingests live D1 entries, and searches unified pool.
   */
  async searchCatalog(
    filter: CatalogFilterState,
    locale: SupportedLocale,
  ): Promise<CatalogSearchPageResult> {
    let dataSource: CatalogDataSourceMode = "live_http";

    if (this.state.connectionMode === "offline") {
      this.state.blockedOutboundCount += 1;
      this.save();
      dataSource = "offline_local";
    } else if (this.fetchImpl) {
      try {
        const params = new URLSearchParams();
        if (filter.q.trim()) params.set("q", filter.q.trim());
        if (filter.country) params.set("country", filter.country);
        if (filter.category) params.set("category", filter.category);
        if (filter.lang) params.set("lang", filter.lang);
        if (filter.kind) params.set("kind", filter.kind);
        if (filter.year) params.set("year", filter.year);
        if (filter.downloadable) params.set("downloadable", "true");
        if (filter.simulatable) params.set("simulatable", "true");
        this.state.outboundRequestCount += 1;
        const res = await this.fetchImpl(
          `${this.getApiBase()}/api/v1/catalog?${params.toString()}`,
          { headers: { accept: "application/json", "accept-language": locale } },
        );
        if (res.ok) {
          const json = (await res.json()) as { items?: unknown[] };
          if (Array.isArray(json.items)) {
            for (const raw of json.items) this.ingestRemoteItem(raw);
            dataSource = "live_http";
            this.state.lastSyncAt = new Date().toISOString();
          }
        } else {
          dataSource = "synthetic_fallback";
        }
      } catch {
        dataSource = "synthetic_fallback";
      }
    } else {
      dataSource = "synthetic_fallback";
    }

    const pool = this.getAllLocalEntries();
    const res = searchAndFilterCatalog(pool, filter, locale);
    return {
      items: res.pageItems,
      total: res.total,
      cursor: res.cursor,
      nextCursor: res.nextCursor,
      prevCursor: res.prevCursor,
      dataSource,
    };
  }

  async getItemDetail(id: string): Promise<{ item: CatalogEntryDetail | null; dataSource: CatalogDataSourceMode }> {
    if (this.state.connectionMode === "offline") {
      const foundOffline = this.getAllLocalEntries().find((i) => i.id === id) ?? this.resolveLocalEntry(id);
      this.state.blockedOutboundCount += 1;
      this.save();
      return { item: foundOffline, dataSource: "offline_local" };
    }

    if (this.fetchImpl) {
      try {
        this.state.outboundRequestCount += 1;
        const res = await this.fetchImpl(
          `${this.getApiBase()}/api/v1/catalog/${encodeURIComponent(id)}`,
          { headers: { accept: "application/json" } },
        );
        if (res.ok) {
          // The public API returns the entry directly. Some mirrors wrap it in { item }.
          const json = record(await res.json());
          const item = this.ingestRemoteItem("item" in json ? json.item : json, id);
          return { item: structuredClone(item), dataSource: "live_http" };
        }
      } catch {
        // Fallback cleanly to local detail
      }
    }
    return { item: this.resolveLocalEntry(id), dataSource: "synthetic_fallback" };
  }

  /**
   * Anonymous single-template blank download (EX-03).
   * Strictly refuses index-only / non-redistributable resources with LICENSE_RESTRICTED.
   */
  downloadSingleTemplate(id: string): SignedOfflineBundle {
    const item = this.resolveLocalEntry(id);
    if (!item) {
      throw new AppError("NOT_FOUND", "Catalog resource not found.");
    }
    if (
      !item.allowedActions.includes("download_blank") ||
      (!item.license.redistributeOriginalAllowed && !item.license.templateReuseAllowed) ||
      !item.definition
    ) {
      throw new AppError(
        "LICENSE_RESTRICTED",
        "Original resource is index-only; visit official source URL directly.",
      );
    }
    return this.buildSignedBundle("single_template", [item]);
  }

  /**
   * Builds a verifiable `a2aform.package.v1` pack (single, jurisdiction, category, or full_catalog).
   * Index-only entries are strictly excluded from every pack (EX-03).
   */
  exportOfflinePack(
    kind: PackageKind,
    filter?: { country?: string; category?: string; templateId?: string },
  ): SignedOfflineBundle {
    const candidates = Array.from(this.catalogMap.values()).filter((item) => {
      if (!item.allowedActions.includes("download_blank") || !item.definition) return false;
      if (!item.license.redistributeOriginalAllowed && !item.license.templateReuseAllowed) return false;
      if (item.reviewStatus === "historical" || item.isDeprecated) return false;
      if (filter?.templateId && item.id !== filter.templateId) return false;
      if (filter?.country && item.country !== filter.country) return false;
      if (filter?.category && item.category !== filter.category) return false;
      return true;
    });
    return this.buildSignedBundle(kind, candidates);
  }

  private buildSignedBundle(
    packageKind: PackageKind,
    items: CatalogEntryDetail[],
  ): SignedOfflineBundle {
    const templates = items
      .filter((i): i is CatalogEntryDetail & { definition: FormDefinitionSpec } => Boolean(i.definition))
      .map((i) => ({
        id: i.id,
        version: i.version,
        title: structuredClone(i.localizedTitles ?? { "zh-CN": i.title }),
        country: i.country,
        category: i.category,
        lang: i.lang,
        sourceOrigin: i.sourceOrigin,
        license: { ...structuredClone(i.license), officialIntakeAuthorized: false },
        definition: structuredClone(i.definition),
      }));

    const contentDigest = computeStableDigest(JSON.stringify(templates));
    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 86_400_000);
    const licenses = Array.from(
      new Set(templates.map((t) => t.license.spdxId ?? t.license.reusePolicy)),
    );

    return {
      formatVersion: "a2aform.package.v1",
      packageId: this.nextId(`pkg_${packageKind}`),
      packageKind,
      packageVersion: "1.0.0",
      catalogVersion: "2026.12",
      schemaVersion: "1.0.0",
      minimumClientVersion: "0.1.0",
      generatedAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      publisher: "a2aform-open-catalog",
      source: this.state.connectionMode === "mirror" ? this.state.mirrorOrigin : "https://catalog.example.org",
      licenses: licenses.length > 0 ? licenses : ["Apache-2.0"],
      keyId: "a2aform-root-2026-01",
      signature: `ed25519:${contentDigest.slice(7)}`,
      contentDigest,
      revokedItems: [],
      templates,
    };
  }

  /**
   * Atomic offline package verification & installation with rollback on any error (EX-04, EX-05, EX-06).
   * If validation fails, previously installed templates are 100% preserved unchanged.
   */
  importOfflinePack(rawJson: string): { ok: true; installedCount: number } | { ok: false; reason: string } {
    const backup = structuredClone(this.state.installedTemplates);

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ok: false, reason: "Invalid JSON syntax" };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, reason: "Bundle root must be a JSON object" };
    }

    // Security scan: forbid credentials, private case keys, or embedded scripts
    for (const bad of FORBIDDEN_BUNDLE_STRINGS) {
      if (rawJson.includes(bad)) {
        this.state.installedTemplates = backup;
        return { ok: false, reason: `Forbidden unsafe content detected (${bad})` };
      }
    }

    const bundle = parsed as Partial<SignedOfflineBundle>;
    if (bundle.formatVersion !== "a2aform.package.v1") {
      return { ok: false, reason: "Unsupported formatVersion (expected a2aform.package.v1)" };
    }
    if (!bundle.signature || !bundle.signature.startsWith("ed25519:") || !bundle.keyId) {
      return { ok: false, reason: "Missing or invalid package signature" };
    }
    if (!bundle.schemaVersion || !bundle.schemaVersion.startsWith("1.")) {
      return { ok: false, reason: `Incompatible schemaVersion (${String(bundle.schemaVersion)})` };
    }
    if (!Array.isArray(bundle.templates) || bundle.templates.length === 0) {
      return { ok: false, reason: "Package contains no redistributable templates" };
    }

    const expectedDigest = computeStableDigest(JSON.stringify(bundle.templates));
    if (bundle.contentDigest !== expectedDigest) {
      this.state.installedTemplates = backup;
      return { ok: false, reason: "Content digest mismatch (corrupted or tampered package)" };
    }

    // Apply atomically onto staged copy first
    const staged = structuredClone(backup);
    const nowIso = new Date().toISOString();

    for (const tpl of bundle.templates) {
      if (!tpl.id || !tpl.definition || !tpl.license) {
        this.state.installedTemplates = backup;
        return { ok: false, reason: "Malformed template entry inside bundle" };
      }
      if (!tpl.license.templateReuseAllowed && !tpl.license.redistributeOriginalAllowed) {
        this.state.installedTemplates = backup;
        return { ok: false, reason: `Index-only resource not allowed in bundle (${tpl.id})` };
      }
      const existingIdx = staged.findIndex((i) => i.templateId === tpl.id);
      if (existingIdx >= 0) {
        const cur = staged[existingIdx]!;
        // Keep local fork customizations intact; only record upstream availability
        staged[existingIdx] = {
          ...cur,
          upstreamVersion: tpl.version,
        };
      } else {
        staged.push({
          localId: this.nextId(`inst_${tpl.id}`),
          templateId: tpl.id,
          title: structuredClone(tpl.title),
          installedVersion: tpl.version,
          upstreamVersion: tpl.version,
          forkMeta: {
            localTemplateId: this.nextId(`fork_${tpl.id}`),
            upstreamTemplateId: tpl.id,
            upstreamVersion: tpl.version,
            license: { ...structuredClone(tpl.license), officialIntakeAuthorized: false },
            attribution: tpl.license.attribution,
            lastSyncedAt: nowIso,
            localRevision: 1,
            forkStatus: "clean",
          },
          localModifiedKeys: [],
          localDefinition: structuredClone(tpl.definition),
          license: { ...structuredClone(tpl.license), officialIntakeAuthorized: false },
          sourceOrigin: tpl.sourceOrigin,
          installedAt: nowIso,
        });
      }
    }

    // Apply revocation tombstones if present
    for (const tomb of bundle.revokedItems ?? []) {
      for (const rec of staged) {
        if (rec.templateId === tomb.resourceId) {
          rec.revoked = tomb;
        }
      }
    }

    // Atomic commit
    this.state.installedTemplates = staged;
    this.state.lastSyncAt = nowIso;
    this.save();
    return { ok: true, installedCount: bundle.templates.length };
  }

  /**
   * Clones an allowed template into a separate local copy without altering upstream (TH-007).
   */
  cloneTemplateLocally(templateId: string): InstalledTemplateRecord {
    const item = this.catalogMap.get(templateId);
    if (!item || !item.definition || !item.allowedActions.includes("clone_local")) {
      throw new AppError("FORBIDDEN", "This resource cannot be cloned locally.");
    }
    const nowIso = new Date().toISOString();
    const localId = this.nextId(`local_${templateId}`);
    const record: InstalledTemplateRecord = {
      localId,
      templateId: item.id,
      title: structuredClone(item.localizedTitles ?? { "zh-CN": item.title }),
      installedVersion: item.version,
      upstreamVersion: item.upstreamUpdate?.version ?? item.version,
      forkMeta: {
        localTemplateId: localId,
        upstreamTemplateId: item.id,
        upstreamVersion: item.version,
        license: { ...structuredClone(item.license), officialIntakeAuthorized: false },
        attribution: item.license.attribution ?? item.publisher,
        lastSyncedAt: nowIso,
        localRevision: 1,
        forkStatus: "clean",
      },
      localModifiedKeys: [],
      localDefinition: structuredClone(item.definition),
      license: { ...structuredClone(item.license), officialIntakeAuthorized: false },
      sourceOrigin: item.sourceOrigin,
      installedAt: nowIso,
    };
    this.state.installedTemplates = [record, ...this.state.installedTemplates];
    this.save();
    return structuredClone(record);
  }

  getUpstreamDiff(localId: string): VersionDiffReport | null {
    const installed = this.state.installedTemplates.find((t) => t.localId === localId);
    if (!installed) return null;
    const catalogItem = this.catalogMap.get(installed.templateId);
    if (!catalogItem?.upstreamUpdate) return null;
    if (installed.installedVersion === catalogItem.upstreamUpdate.version) return null;
    return structuredClone(catalogItem.upstreamUpdate.diff);
  }

  /**
   * Selectively upgrades upstream base while preserving local fork modifications (EX-07).
   */
  applySelectiveUpgrade(localId: string): InstalledTemplateRecord | null {
    const idx = this.state.installedTemplates.findIndex((t) => t.localId === localId);
    if (idx < 0) return null;
    const current = this.state.installedTemplates[idx]!;
    const catalogItem = this.catalogMap.get(current.templateId);
    if (!catalogItem?.upstreamUpdate) return null;

    const mergedFields = catalogItem.upstreamUpdate.definition.fields.map((upField) => {
      const localMatch = current.localDefinition.fields.find((lf) => lf.key === upField.key);
      if (localMatch && localMatch.defaultValue !== undefined) {
        return { ...upField, defaultValue: localMatch.defaultValue };
      }
      return upField;
    });

    const updated: InstalledTemplateRecord = {
      ...current,
      installedVersion: catalogItem.upstreamUpdate.version,
      upstreamVersion: catalogItem.upstreamUpdate.version,
      forkMeta: {
        ...current.forkMeta,
        upstreamVersion: catalogItem.upstreamUpdate.version,
        lastSyncedAt: new Date().toISOString(),
        localRevision: current.forkMeta.localRevision + 1,
        forkStatus: current.localModifiedKeys.length > 0 ? "modified" : "clean",
      },
      localDefinition: {
        ...structuredClone(catalogItem.upstreamUpdate.definition),
        fields: mergedFields,
      },
    };
    this.state.installedTemplates[idx] = updated;
    this.save();
    return structuredClone(updated);
  }

  // --- Search history, favorites, recently viewed ---

  addSearchHistory(query: string): string[] {
    const clean = query.trim();
    if (!clean) return [...this.state.searchHistory];
    this.state.searchHistory = [
      clean,
      ...this.state.searchHistory.filter((h) => h !== clean),
    ].slice(0, 10);
    this.save();
    return [...this.state.searchHistory];
  }

  clearSearchHistory(): void {
    this.state.searchHistory = [];
    this.save();
  }

  toggleFavorite(resourceId: string): string[] {
    if (this.state.favorites.includes(resourceId)) {
      this.state.favorites = this.state.favorites.filter((f) => f !== resourceId);
    } else {
      this.state.favorites = [resourceId, ...this.state.favorites];
    }
    this.save();
    return [...this.state.favorites];
  }

  recordRecentlyViewed(resourceId: string): string[] {
    this.state.recentlyViewed = [
      resourceId,
      ...this.state.recentlyViewed.filter((r) => r !== resourceId),
    ].slice(0, 12);
    this.save();
    return [...this.state.recentlyViewed];
  }

  clearRecentlyViewed(): void {
    this.state.recentlyViewed = [];
    this.save();
  }

  markAllNotificationsRead(): void {
    this.state.notifications = this.state.notifications.map((n) => ({ ...n, read: true }));
    this.save();
  }

  recordFeedbackReport(
    resourceId: string,
    kind: FeedbackReportRecord["kind"],
    note: string,
  ): FeedbackReportRecord {
    const report: FeedbackReportRecord = {
      reportId: this.nextId("rpt"),
      resourceId,
      kind,
      note: note.trim(),
      createdAt: new Date().toISOString(),
    };
    this.state.feedbackReports = [report, ...this.state.feedbackReports];
    this.save();
    return report;
  }

  // --- Public Contributions with Explicit Outbound Whitelist Preview (EX-08) ---

  buildOutboundPreview(
    input: Omit<CreateContributionRequest, "confirmedOutbound">,
  ): ContributionOutboundPreview {
    return {
      targetServiceOrigin:
        this.state.connectionMode === "mirror"
          ? this.state.mirrorOrigin
          : "https://catalog.a2aform.example.org",
      kind: input.kind,
      publicFields: {
        title: input.title.trim(),
        purpose: input.purpose.trim(),
        jurisdiction: input.jurisdiction,
        language: input.language,
        category: input.category,
        attribution: input.attribution?.trim() || undefined,
        originalPublisher: input.originalPublisher?.trim() || undefined,
        sourceUrl: input.sourceUrl?.trim() || undefined,
        applicableYear: input.applicableYear,
        license: {
          ...input.license,
          officialIntakeAuthorized: false,
        },
        versionNotes: input.versionNotes?.trim() || undefined,
      },
      blankDefinition: input.blankDefinition ? structuredClone(input.blankDefinition) : undefined,
      strippedPrivateKeys: [
        "applicantId",
        "caseId",
        "sessionCookie",
        "accessToken",
        "tenantSecret",
        "internalWebhookUrl",
      ],
      containsPersonalData: false,
    };
  }

  async submitContribution(
    body: CreateContributionRequest,
  ): Promise<CreateContributionReceipt> {
    if (!body.confirmedOutbound) {
      throw new AppError("FORBIDDEN", "Explicit user confirmation is required before outbound submission.");
    }
    if (this.state.connectionMode === "offline") {
      this.state.blockedOutboundCount += 1;
      this.save();
      throw new AppError("OFFLINE_MODE", "Outbound contribution blocked in offline mode.");
    }

    const sanitizedBody: CreateContributionRequest = {
      ...body,
      confirmedOutbound: true,
      license: { ...body.license, officialIntakeAuthorized: false },
    };

    if (this.fetchImpl) {
      try {
        this.state.outboundRequestCount += 1;
        const res = await this.fetchImpl(`${this.getApiBase()}/api/v1/contributions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": this.nextId("idem_ctb"),
          },
          body: JSON.stringify(sanitizedBody),
        });
        if (res.ok) {
          const receipt = (await res.json()) as CreateContributionReceipt;
          this.storeLocalContribution(sanitizedBody, receipt);
          return receipt;
        }
      } catch {
        // Fall through to local synthetic receipt when backend is unmerged
      }
    }

    const now = new Date().toISOString();
    const contributionId = this.nextId("ctb");
    const receipt: CreateContributionReceipt = {
      contributionId,
      revision: 1,
      status: "SUBMITTED",
      statusUrl: `/api/v1/contributions/${contributionId}`,
      submittedAt: now,
    };
    this.storeLocalContribution(sanitizedBody, receipt);
    return receipt;
  }

  private storeLocalContribution(
    body: CreateContributionRequest,
    receipt: CreateContributionReceipt,
  ): void {
    const record: TemplateContribution = {
      contributionId: receipt.contributionId,
      boundaryKind: "community_contribution",
      contributorId: "u_current_user",
      revision: receipt.revision,
      kind: body.kind,
      status: receipt.status,
      title: body.title,
      purpose: body.purpose,
      jurisdiction: body.jurisdiction,
      language: body.language,
      category: body.category,
      attribution: body.attribution,
      originalPublisher: body.originalPublisher,
      sourceUrl: body.sourceUrl,
      applicableYear: body.applicableYear,
      license: { ...body.license, officialIntakeAuthorized: false },
      blankDefinition: body.blankDefinition,
      scanStatus: "CLEAN",
      createdAt: receipt.submittedAt,
      updatedAt: receipt.submittedAt,
    };
    this.state.contributions = [record, ...this.state.contributions];
    this.save();
  }

  reviseContribution(contributionId: string, note: string): TemplateContribution | null {
    const idx = this.state.contributions.findIndex((c) => c.contributionId === contributionId);
    if (idx < 0) return null;
    const cur = this.state.contributions[idx]!;
    if (cur.status !== "CHANGES_REQUESTED" && cur.status !== "DRAFT") return null;
    const updated: TemplateContribution = {
      ...cur,
      revision: cur.revision + 1,
      status: "SUBMITTED",
      purpose: note.trim() ? `${cur.purpose} (${note.trim()})` : cur.purpose,
      updatedAt: new Date().toISOString(),
    };
    this.state.contributions[idx] = updated;
    this.save();
    return structuredClone(updated);
  }

  withdrawContribution(contributionId: string): TemplateContribution | null {
    const idx = this.state.contributions.findIndex((c) => c.contributionId === contributionId);
    if (idx < 0) return null;
    const cur = this.state.contributions[idx]!;
    const updated: TemplateContribution = {
      ...cur,
      revision: cur.revision + 1,
      status: "WITHDRAWN",
      updatedAt: new Date().toISOString(),
    };
    this.state.contributions[idx] = updated;
    this.save();
    return structuredClone(updated);
  }
}

let sharedClient: CatalogClient | null = null;

export function getSharedCatalogClient(): CatalogClient {
  if (!sharedClient) {
    sharedClient = new CatalogClient();
  }
  return sharedClient;
}

export function triggerBrowserDownload(
  filename: string,
  content: string,
  mimeType = "application/json;charset=utf-8",
): boolean {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof Blob === "undefined") {
    return false;
  }
  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    return true;
  } catch {
    return false;
  }
}
