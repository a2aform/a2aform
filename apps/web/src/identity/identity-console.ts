import type {
  AuthProviderDescriptor,
  ConfirmationChallenge,
  Delegation,
  Locale,
  Role,
  SanitizedOutboundContributionPreview,
  SubmissionSnapshotForConfirmation,
} from "../../../../packages/adapters/identity/src/index.ts";
import {
  isLoopbackHostname,
  sendConfirmedOutboundContribution,
  type OutboundSendResult,
} from "../../../../packages/adapters/identity/src/index.ts";
import type { FetchLike } from "./manifest-guard.ts";

export interface IdentityConsoleCopy {
  authTitle: string;
  authSubtitle: string;
  realProtocolBadge: string;
  testDoubleBadge: string;
  noCloudAccountNote: string;
  localDevWarning: string;
  signInAction: string;
  orgSwitcherTitle: string;
  orgSwitchWarning: string;
  switchOrgAction: string;
  activeBadge: string;
  grantsTitle: string;
  grantsSubtitle: string;
  aiNeverSubmitWarning: string;
  revokeAction: string;
  revokedBadge: string;
  expiredBadge: string;
  activeGrantBadge: string;
  noGrantsText: string;
  allowedActionsLabel: string;
  allowedFieldsLabel: string;
  expiresAtLabel: string;
  confirmTitle: string;
  confirmSubtitle: string;
  recipientLabel: string;
  formNameLabel: string;
  templateVersionLabel: string;
  applicationVersionLabel: string;
  dataPurposeLabel: string;
  fieldsSummaryLabel: string;
  attachmentsSummaryLabel: string;
  declarationsLabel: string;
  digestLabel: string;
  confirmSubmitAction: string;
  confirmInvalidatedWarning: string;
  confirmExpiredWarning: string;
  outboundTitle: string;
  outboundSubtitle: string;
  targetServiceLabel: string;
  strippedKeysLabel: string;
  noLocalCredentialsNote: string;
  cancelAction: string;
  confirmOutboundAction: string;
}

export const IDENTITY_CONSOLE_COPY: Readonly<Record<Locale, IdentityConsoleCopy>> = {
  "zh-CN": {
    authTitle: "身份认证与登录",
    authSubtitle: "公开目录浏览与有许可空白模板下载无需云账号；正式办理与管理请使用机构认可的身份源登录。",
    realProtocolBadge: "标准协议实现",
    testDoubleBadge: "本地受控测试替身",
    noCloudAccountNote: "无需 SaaS 账号即可浏览公开目录并下载获许可空白模板。",
    localDevWarning: "本地开发测试身份仅限本机回环开发环境使用，生产与预发布环境强制关闭。",
    signInAction: "继续登录",
    orgSwitcherTitle: "切换当前组织上下文",
    orgSwitchWarning: "切换组织将轮换会话并清理原组织缓存，权限与数据范围完全独立。",
    switchOrgAction: "切换到此组织",
    activeBadge: "当前激活",
    grantsTitle: "AI 助手最小权限授权管理",
    grantsSubtitle: "查看并随时撤销已授予 AI 助手的表单访问范围。撤销后立即生效。",
    aiNeverSubmitWarning: "AI 助手默认不可代替您正式提交、签署重要声明、自动投稿公开模板或将练习转为正式申请。",
    revokeAction: "立即撤销",
    revokedBadge: "已撤销",
    expiredBadge: "已过期",
    activeGrantBadge: "生效中",
    noGrantsText: "当前没有已授权的 AI 助手委托。",
    allowedActionsLabel: "允许动作",
    allowedFieldsLabel: "允许字段",
    expiresAtLabel: "有效期至",
    confirmTitle: "本人提交确认摘要",
    confirmSubtitle: "请核对以下接收机构、版本、字段、附件与声明。内容或附件发生任何变更都会使旧确认立即失效。",
    recipientLabel: "接收机构",
    formNameLabel: "表单名称",
    templateVersionLabel: "模板版本",
    applicationVersionLabel: "申请版本",
    dataPurposeLabel: "数据用途",
    fieldsSummaryLabel: "即将提交字段摘要",
    attachmentsSummaryLabel: "附件清单摘要",
    declarationsLabel: "重要声明（必须勾选确认）",
    digestLabel: "摘要绑定",
    confirmSubmitAction: "我已核对并本人确认提交",
    confirmInvalidatedWarning: "申请内容、附件或版本已变更，本确认已失效，请重新发起确认。",
    confirmExpiredWarning: "本确认挑战已过期，请重新发起确认。",
    outboundTitle: "出站投稿确认预览",
    outboundSubtitle: "以下为将上传至目标目录服务的全部公开字段。取消后不会发送任何网络请求。",
    targetServiceLabel: "目标目录服务",
    strippedKeysLabel: "已在本地剔除的私有/内部字段",
    noLocalCredentialsNote: "仅使用独立短期最小权限投稿凭证，绝不转发本地会话 Cookie、数据库凭据或机构内部资料。",
    cancelAction: "取消（不发送请求）",
    confirmOutboundAction: "确认仅上传以上公开内容",
  },
  en: {
    authTitle: "Identity & Sign-In",
    authSubtitle: "Browsing the public catalog and downloading licensed blank templates require no cloud account. Sign in with your organization identity provider for formal intake or administration.",
    realProtocolBadge: "Standard Protocol",
    testDoubleBadge: "Controlled Test Double",
    noCloudAccountNote: "No SaaS cloud account is required to browse the public catalog or download licensed blank templates.",
    localDevWarning: "Local development test identity is restricted to local loopback environments and hard-blocked in staging/production.",
    signInAction: "Continue",
    orgSwitcherTitle: "Switch Active Organization",
    orgSwitchWarning: "Switching organizations rotates your session and clears prior organization caches so permissions and data remain strictly isolated.",
    switchOrgAction: "Switch to organization",
    activeBadge: "Active",
    grantsTitle: "AI Assistant Delegation Grants",
    grantsSubtitle: "Review and revoke least-privilege permissions granted to AI assistants at any time. Revocation takes effect immediately.",
    aiNeverSubmitWarning: "AI assistants are blocked by default from formal submission, signing declarations, auto-contributing templates, or converting simulations into formal applications.",
    revokeAction: "Revoke immediately",
    revokedBadge: "Revoked",
    expiredBadge: "Expired",
    activeGrantBadge: "Active",
    noGrantsText: "No AI assistant delegations have been granted.",
    allowedActionsLabel: "Allowed actions",
    allowedFieldsLabel: "Allowed fields",
    expiresAtLabel: "Expires at",
    confirmTitle: "Applicant Submission Confirmation",
    confirmSubtitle: "Verify the recipient, versions, field summary, attachments, and declarations below. Any change invalidates this confirmation immediately.",
    recipientLabel: "Recipient organization",
    formNameLabel: "Form name",
    templateVersionLabel: "Template version",
    applicationVersionLabel: "Application version",
    dataPurposeLabel: "Data purpose",
    fieldsSummaryLabel: "Fields summary",
    attachmentsSummaryLabel: "Attachments summary",
    declarationsLabel: "Important declarations (acknowledgment required)",
    digestLabel: "Bound payload digest",
    confirmSubmitAction: "I have reviewed and confirm submission",
    confirmInvalidatedWarning: "Application content, attachments, or version changed; this confirmation is invalidated. Request a fresh confirmation.",
    confirmExpiredWarning: "This confirmation challenge has expired. Request a fresh confirmation.",
    outboundTitle: "Outbound Contribution Preview",
    outboundSubtitle: "Only the public fields shown below will be uploaded to the target catalog service. Canceling sends zero network requests.",
    targetServiceLabel: "Target catalog service",
    strippedKeysLabel: "Private/internal keys stripped locally",
    noLocalCredentialsNote: "Uses an independent short-lived least-privilege token; local session cookies, database credentials, and internal records are never forwarded.",
    cancelAction: "Cancel (send nothing)",
    confirmOutboundAction: "Confirm and upload public fields only",
  },
  ja: {
    authTitle: "本人認証とサインイン",
    authSubtitle: "公開カタログの閲覧と許可済みテンプレートのダウンロードにクラウドアカウントは不要です。正式手続きは組織の認証基盤でログインしてください。",
    realProtocolBadge: "標準プロトコル",
    testDoubleBadge: "制御テストダブル",
    noCloudAccountNote: "公開カタログの閲覧や許可済み白紙テンプレートの取得にSaaSアカウントは不要です。",
    localDevWarning: "ローカル開発テストIDはローカルループバック環境限定であり、ステージング・本番では厳格に拒否されます。",
    signInAction: "サインインを続行",
    orgSwitcherTitle: "利用中の組織を切り替え",
    orgSwitchWarning: "組織を切り替えるとセッションが再発行され、前の組織のキャッシュと権限範囲が完全に分離されます。",
    switchOrgAction: "この組織に切り替え",
    activeBadge: "現在選択中",
    grantsTitle: "AIアシスタント最小権限委任の管理",
    grantsSubtitle: "AIアシスタントに付与したアクセス権限を確認し、いつでも即時取り消しできます。",
    aiNeverSubmitWarning: "AIアシスタントは正式提出、重要宣言の署名、テンプレート自動投稿、模擬練習の正式申請化を行えません。",
    revokeAction: "即時取り消し",
    revokedBadge: "取り消し済み",
    expiredBadge: "期限切れ",
    activeGrantBadge: "有効",
    noGrantsText: "現在、AIアシスタントへの委任はありません。",
    allowedActionsLabel: "許可された操作",
    allowedFieldsLabel: "許可された項目",
    expiresAtLabel: "有効期限",
    confirmTitle: "ご本人による提出確認サマリー",
    confirmSubtitle: "提出先・バージョン・入力概要・添付・宣言を確認してください。内容や添付が変更されると確認は即座に無効になります。",
    recipientLabel: "受理機関",
    formNameLabel: "フォーム名",
    templateVersionLabel: "テンプレート版",
    applicationVersionLabel: "申請バージョン",
    dataPurposeLabel: "利用目的",
    fieldsSummaryLabel: "提出項目の概要",
    attachmentsSummaryLabel: "添付ファイル一覧",
    declarationsLabel: "重要宣言（同意必須）",
    digestLabel: "ダイジェスト拘束",
    confirmSubmitAction: "内容を確認し本人として提出を確定",
    confirmInvalidatedWarning: "内容・添付・バージョンが変更されたため確認は無効になりました。再度確認を開始してください。",
    confirmExpiredWarning: "確認チャレンジの有効期限が切れました。再度確認を開始してください。",
    outboundTitle: "外部投稿プレビュー確認",
    outboundSubtitle: "送信される公開項目のみを表示しています。キャンセルすると通信は一切発生しません。",
    targetServiceLabel: "送信先カタログ",
    strippedKeysLabel: "ローカルで除外された非公開項目",
    noLocalCredentialsNote: "独立した短命最小権限トークンのみを使用し、ローカルCookie・DB資格情報・組織内部資料は送信しません。",
    cancelAction: "キャンセル（送信しない）",
    confirmOutboundAction: "公開内容のみを送信することに同意",
  },
  es: {
    authTitle: "Identidad e inicio de sesión",
    authSubtitle: "Explorar el catálogo público y descargar plantillas con licencia no requiere cuenta en la nube. Inicie sesión con el proveedor de su organización para trámites formales.",
    realProtocolBadge: "Protocolo estándar",
    testDoubleBadge: "Doble de prueba controlado",
    noCloudAccountNote: "No se requiere cuenta SaaS para explorar el catálogo público ni descargar plantillas en blanco con licencia.",
    localDevWarning: "La identidad local de prueba está restringida a loopback local y bloqueada en preproducción y producción.",
    signInAction: "Continuar",
    orgSwitcherTitle: "Cambiar organización activa",
    orgSwitchWarning: "Cambiar de organización rota la sesión y limpia las cachés previas para mantener permisos y datos estrictamente aislados.",
    switchOrgAction: "Cambiar a esta organización",
    activeBadge: "Activa",
    grantsTitle: "Delegaciones de privilegio mínimo para IA",
    grantsSubtitle: "Revise y revoque en cualquier momento los permisos delegados a asistentes de IA. La revocación es inmediata.",
    aiNeverSubmitWarning: "Los asistentes de IA tienen prohibido enviar solicitudes formales, firmar declaraciones, publicar plantillas o convertir simulaciones en trámites reales.",
    revokeAction: "Revocar de inmediato",
    revokedBadge: "Revocada",
    expiredBadge: "Expirada",
    activeGrantBadge: "Activa",
    noGrantsText: "No hay delegaciones de asistentes de IA registradas.",
    allowedActionsLabel: "Acciones permitidas",
    allowedFieldsLabel: "Campos permitidos",
    expiresAtLabel: "Vence el",
    confirmTitle: "Resumen de confirmación del solicitante",
    confirmSubtitle: "Verifique el destinatario, versiones, resumen de campos, adjuntos y declaraciones. Cualquier cambio invalida esta confirmación de inmediato.",
    recipientLabel: "Organización receptora",
    formNameLabel: "Nombre del formulario",
    templateVersionLabel: "Versión de plantilla",
    applicationVersionLabel: "Versión de solicitud",
    dataPurposeLabel: "Finalidad de los datos",
    fieldsSummaryLabel: "Resumen de campos",
    attachmentsSummaryLabel: "Resumen de adjuntos",
    declarationsLabel: "Declaraciones importantes (obligatorio aceptar)",
    digestLabel: "Resumen criptográfico",
    confirmSubmitAction: "He revisado y confirmo el envío",
    confirmInvalidatedWarning: "El contenido, los adjuntos o la versión cambiaron; esta confirmación quedó invalidada. Solicite una nueva.",
    confirmExpiredWarning: "El desafío de confirmación expiró. Solicite uno nuevo.",
    outboundTitle: "Vista previa de contribución saliente",
    outboundSubtitle: "Solo se subirán los campos públicos mostrados abajo. Cancelar no envía ninguna solicitud de red.",
    targetServiceLabel: "Servicio de catálogo destino",
    strippedKeysLabel: "Claves privadas eliminadas localmente",
    noLocalCredentialsNote: "Usa un token independiente de corta duración y privilegio mínimo; nunca reenvía cookies locales, credenciales de base de datos ni datos internos.",
    cancelAction: "Cancelar (no enviar)",
    confirmOutboundAction: "Confirmar y subir solo los campos públicos",
  },
};

export function getIdentityConsoleCopy(locale: Locale): IdentityConsoleCopy {
  return IDENTITY_CONSOLE_COPY[locale] ?? IDENTITY_CONSOLE_COPY["zh-CN"];
}

export interface OrganizationSummary {
  tenantId: string;
  organizationId: string;
  displayName: string;
  roles: readonly Role[];
  active: boolean;
}

export interface AuthPageViewModel {
  subPath: string;
  locale: Locale;
  visibleProviders: AuthProviderDescriptor[];
  localDevAllowed: boolean;
  copy: IdentityConsoleCopy;
}

/**
 * Builds the Auth page view model, strictly hiding local_dev providers outside local loopback.
 */
export function buildAuthPageViewModel(params: {
  subPath: string;
  locale: Locale;
  providers: readonly AuthProviderDescriptor[];
  appEnv?: string;
  hostname?: string;
}): AuthPageViewModel {
  const localDevAllowed =
    (params.appEnv ?? "").trim().toLowerCase() === "local" &&
    Boolean(params.hostname && isLoopbackHostname(params.hostname.split(":")[0] ?? ""));

  const visibleProviders = params.providers.filter((p) => {
    if (p.method === "local_dev" && !localDevAllowed) return false;
    return true;
  });

  return {
    subPath: params.subPath,
    locale: params.locale,
    visibleProviders,
    localDevAllowed,
    copy: getIdentityConsoleCopy(params.locale),
  };
}

export interface DelegationDisplayItem {
  grantId: string;
  agent: string;
  resource: string;
  audience: string;
  allowedActions: readonly string[];
  allowedFields: readonly string[];
  expiresAt: string;
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
  canRevoke: boolean;
}

export interface GrantsPageViewModel {
  locale: Locale;
  items: DelegationDisplayItem[];
  copy: IdentityConsoleCopy;
}

export function buildGrantsPageViewModel(params: {
  locale: Locale;
  delegations: readonly Delegation[];
  nowMs?: number;
}): GrantsPageViewModel {
  const now = params.nowMs ?? Date.now();
  const items: DelegationDisplayItem[] = params.delegations.map((d) => {
    const status: "ACTIVE" | "REVOKED" | "EXPIRED" = d.revokedAt
      ? "REVOKED"
      : Date.parse(d.expiresAt) <= now
        ? "EXPIRED"
        : "ACTIVE";
    return {
      grantId: d.grantId,
      agent: d.agent,
      resource: d.resource,
      audience: d.audience,
      allowedActions: [...d.allowedActions],
      allowedFields: [...d.allowedFields],
      expiresAt: d.expiresAt,
      status,
      canRevoke: status === "ACTIVE",
    };
  });
  return {
    locale: params.locale,
    items,
    copy: getIdentityConsoleCopy(params.locale),
  };
}

export interface ConfirmationSummaryViewModel {
  locale: Locale;
  challenge: ConfirmationChallenge;
  isExpired: boolean;
  isInvalidated: boolean;
  canConfirm: boolean;
  copy: IdentityConsoleCopy;
}

export function buildConfirmationSummaryViewModel(params: {
  locale: Locale;
  challenge: ConfirmationChallenge;
  acknowledgedDeclarations: boolean;
  nowMs?: number;
}): ConfirmationSummaryViewModel {
  const now = params.nowMs ?? Date.now();
  const isExpired =
    params.challenge.status === "EXPIRED" || Date.parse(params.challenge.expiresAt) <= now;
  const isInvalidated =
    params.challenge.status === "INVALIDATED" || params.challenge.status === "REVOKED";
  const canConfirm =
    params.challenge.status === "OPEN" &&
    !isExpired &&
    !isInvalidated &&
    params.acknowledgedDeclarations === true;

  return {
    locale: params.locale,
    challenge: params.challenge,
    isExpired,
    isInvalidated,
    canConfirm,
    copy: getIdentityConsoleCopy(params.locale),
  };
}

export interface OutboundContributionViewModel {
  locale: Locale;
  preview: SanitizedOutboundContributionPreview;
  copy: IdentityConsoleCopy;
}

export function buildOutboundContributionViewModel(params: {
  locale: Locale;
  preview: SanitizedOutboundContributionPreview;
}): OutboundContributionViewModel {
  return {
    locale: params.locale,
    preview: params.preview,
    copy: getIdentityConsoleCopy(params.locale),
  };
}

/**
 * Browser-side client for extended G02 endpoints (org switching, delegations,
 * confirmation challenges, and zero-request-on-cancel outbound contributions).
 */
export class WebIdentityConsoleClient {
  private readonly baseUrl: string;
  private readonly fetcher: FetchLike;
  private csrfToken: string | null;

  constructor(options: { baseUrl?: string; fetcher?: FetchLike; csrfToken?: string | null } = {}) {
    this.baseUrl = options.baseUrl ?? "";
    this.fetcher = options.fetcher ?? fetch;
    this.csrfToken = options.csrfToken ?? null;
  }

  setCsrfToken(token: string | null): void {
    this.csrfToken = token;
  }

  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  async listProviders(): Promise<AuthProviderDescriptor[]> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/identity/providers`, {
      method: "GET",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Failed to fetch providers: ${res.status}`);
    const data = (await res.json()) as { providers: AuthProviderDescriptor[] };
    return data.providers;
  }

  async switchOrganization(targetTenantId: string): Promise<{
    activeTenantId: string;
    activeOrganizationId: string;
    roles: Role[];
    csrfToken: string;
    invalidatedCacheNamespaces: string[];
  }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    const res = await this.fetcher(`${this.baseUrl}/api/v1/me/organizations/switch`, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({ targetTenantId }),
    });
    if (!res.ok) throw new Error(`Organization switch failed: ${res.status}`);
    const data = (await res.json()) as {
      activeTenantId: string;
      activeOrganizationId: string;
      roles: Role[];
      csrfToken: string;
      invalidatedCacheNamespaces: string[];
    };
    this.csrfToken = data.csrfToken;
    return data;
  }

  async listDelegations(): Promise<Delegation[]> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/me/delegations`, {
      method: "GET",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Failed to list delegations: ${res.status}`);
    const data = (await res.json()) as { items: Delegation[] };
    return data.items;
  }

  async revokeDelegation(grantId: string): Promise<{ grantId: string; revokedAt: string }> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    const res = await this.fetcher(
      `${this.baseUrl}/api/v1/me/delegations/${encodeURIComponent(grantId)}/revoke`,
      {
        method: "POST",
        credentials: "same-origin",
        headers,
      },
    );
    if (!res.ok) throw new Error(`Failed to revoke delegation: ${res.status}`);
    return (await res.json()) as { grantId: string; revokedAt: string };
  }

  async confirmSubmissionChallenge(params: {
    challengeId: string;
    idempotencyKey: string;
    acknowledgedDeclarations: boolean;
    liveSnapshot: SubmissionSnapshotForConfirmation;
  }): Promise<unknown> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      "idempotency-key": params.idempotencyKey,
    };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    const res = await this.fetcher(
      `${this.baseUrl}/api/v1/confirmations/challenges/${encodeURIComponent(params.challengeId)}/confirm`,
      {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          acknowledgedDeclarations: params.acknowledgedDeclarations,
          liveSnapshot: params.liveSnapshot,
        }),
      },
    );
    if (!res.ok) throw new Error(`Confirmation failed: ${res.status}`);
    return res.json();
  }

  /**
   * EX-08: Sends confirmed public contribution ONLY if userConfirmed === true;
   * canceling sends strictly ZERO network requests.
   */
  async submitOutboundContribution(params: {
    preview: SanitizedOutboundContributionPreview;
    userConfirmed: boolean;
    outboundToken?: string;
    idempotencyKey: string;
  }): Promise<OutboundSendResult> {
    return sendConfirmedOutboundContribution({
      preview: params.preview,
      userConfirmed: params.userConfirmed,
      outboundToken: params.outboundToken,
      idempotencyKey: params.idempotencyKey,
      fetcher: this.fetcher,
    });
  }
}
