// 邮件模板：zh-CN / en / ja / es。邮件只含机构名、非敏感状态说明与普通机构入口，
// 不含租约原文、附件、申请人姓名或可直接操作的授权链接（AF-031）。

export const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export type NotificationKind =
  | "CASE_SUBMITTED"
  | "NEEDS_INFO"
  | "CORRECTION_REMINDER"
  | "CASE_ACCEPTED"
  | "REVIEW_ASSIGNED"
  | "CONTRIBUTION_RECEIVED"
  | "CONTRIBUTION_CHANGES_REQUESTED"
  | "CONTRIBUTION_APPROVED"
  | "CONTRIBUTION_REJECTED"
  | "TEMPLATE_PUBLISHED"
  | "TEMPLATE_UPDATED"
  | "TEMPLATE_REVOKED";

export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  "CASE_SUBMITTED",
  "NEEDS_INFO",
  "CORRECTION_REMINDER",
  "CASE_ACCEPTED",
  "REVIEW_ASSIGNED",
  "CONTRIBUTION_RECEIVED",
  "CONTRIBUTION_CHANGES_REQUESTED",
  "CONTRIBUTION_APPROVED",
  "CONTRIBUTION_REJECTED",
  "TEMPLATE_PUBLISHED",
  "TEMPLATE_UPDATED",
  "TEMPLATE_REVOKED",
];

type Template = { subject: string; body: string };

const T: Record<Locale, Record<NotificationKind | "footer", Template | string>> = {
  "zh-CN": {
    CASE_SUBMITTED: { subject: "{name} 已收到一份申请", body: "您的申请已提交并收到。详情请登录机构网站查看。" },
    NEEDS_INFO: { subject: "{name} 有一条补件通知", body: "您的申请需要补充材料。请登录机构网站，在原申请中查看需要补交的项目。" },
    CORRECTION_REMINDER: { subject: "{name} 提醒您补交材料", body: "您的申请仍在等待补交材料。请登录机构网站继续办理。" },
    CASE_ACCEPTED: { subject: "{name} 已确认材料收齐", body: "您的申请材料已确认收齐。后续审批结果由机构另行通知。" },
    REVIEW_ASSIGNED: { subject: "{name} 有一份待核对的申请", body: "有一份已提交的申请等待您核对。请登录机构网站查看。" },
    CONTRIBUTION_RECEIVED: { subject: "{name} 已收到您的模板投稿", body: "您的模板或公开来源投稿已进入候选审核队列。请登录系统查看审核进度。" },
    CONTRIBUTION_CHANGES_REQUESTED: { subject: "{name} 模板投稿需要调整", body: "审核人员对您的投稿提出了修订建议。请登录系统按原投稿号查看理由并提交新修订。" },
    CONTRIBUTION_APPROVED: { subject: "{name} 您的模板投稿已通过审核", body: "您的模板投稿已通过独立审核，即将或已完成发布。请登录系统查看状态。" },
    CONTRIBUTION_REJECTED: { subject: "{name} 模板投稿未通过审核", body: "您的模板投稿本次未通过审核。请登录系统查看可操作说明。" },
    TEMPLATE_PUBLISHED: { subject: "{name} 新模板版本已发布", body: "已审核通过的新模板版本已发布至公开目录，可供下载与复用。请通过安全入口查看。" },
    TEMPLATE_UPDATED: { subject: "{name} 已关注模板有可用更新", body: "您已安装或关注的公共模板发布了新版本。升级前可预览差异，不会自动覆盖本地派生副本。" },
    TEMPLATE_REVOKED: { subject: "{name} 重要通知：模板已撤回或下架", body: "某项公共模板已被撤回或下架，新下载与复制已停止。请登录管理台核对本机构实例，历史回执保持可查。" },
    footer: "入口：{link}\n本邮件由系统自动发送，请勿直接回复。请勿通过邮件发送申请材料。",
  },
  en: {
    CASE_SUBMITTED: { subject: "{name}: your application was received", body: "Your application has been submitted and received. Sign in to your organization's website to see the details." },
    NEEDS_INFO: { subject: "{name}: more information is needed", body: "Your application needs additional documents or information. Sign in to your organization's website and open your existing application to see what to add." },
    CORRECTION_REMINDER: { subject: "{name}: reminder to add documents", body: "Your application is still waiting for additional documents. Sign in to your organization's website to continue." },
    CASE_ACCEPTED: { subject: "{name}: documents confirmed complete", body: "The documents for your application have been confirmed complete. The organization will notify you separately about its decision." },
    REVIEW_ASSIGNED: { subject: "{name}: an application is ready for review", body: "A submitted application is waiting for your review. Sign in to your organization's website to view it." },
    CONTRIBUTION_RECEIVED: { subject: "{name}: your template contribution was received", body: "Your template or source contribution has entered the moderation queue. Sign in to track its review progress." },
    CONTRIBUTION_CHANGES_REQUESTED: { subject: "{name}: changes requested for your contribution", body: "A reviewer requested updates to your contribution. Sign in to view the actionable feedback and submit a new revision under the same contribution ID." },
    CONTRIBUTION_APPROVED: { subject: "{name}: your contribution passed review", body: "Your contribution passed independent review and is cleared for publication. Sign in to view its status." },
    CONTRIBUTION_REJECTED: { subject: "{name}: your contribution was declined", body: "Your contribution was not accepted in this review round. Sign in to view the reviewer note." },
    TEMPLATE_PUBLISHED: { subject: "{name}: a new template version is published", body: "A verified template version has been published to the public catalog and is available for download. Open the portal link below for details." },
    TEMPLATE_UPDATED: { subject: "{name}: a template update is available", body: "A newer version of a public template you track is available. You can preview version differences before upgrading; local forks are never overwritten automatically." },
    TEMPLATE_REVOKED: { subject: "{name}: important notice — template revoked or delisted", body: "A public template has been revoked or delisted and new downloads or copies are stopped. Sign in to review affected instances; historical receipts remain accessible." },
    footer: "Entry: {link}\nThis message was sent automatically. Please do not reply, and do not send application documents by email.",
  },
  ja: {
    CASE_SUBMITTED: { subject: "{name}：申請を受け付けました", body: "申請が提出され、受け付けられました。詳細は所属組織のサイトにログインしてご確認ください。" },
    NEEDS_INFO: { subject: "{name}：追加書類のお願い", body: "申請に追加の書類または情報が必要です。所属組織のサイトにログインし、元の申請から必要な項目をご確認ください。" },
    CORRECTION_REMINDER: { subject: "{name}：追加書類のご提出について", body: "申請は追加書類の提出待ちです。所属組織のサイトにログインして手続きを続けてください。" },
    CASE_ACCEPTED: { subject: "{name}：書類がそろったことを確認しました", body: "申請書類がそろっていることを確認しました。その後の審査結果は組織から別途ご連絡します。" },
    REVIEW_ASSIGNED: { subject: "{name}：確認待ちの申請があります", body: "提出済みの申請が確認をお待ちしています。所属組織のサイトにログインしてご確認ください。" },
    CONTRIBUTION_RECEIVED: { subject: "{name}：テンプレート投稿を受け付けました", body: "テンプレートまたは公開出典の投稿が審査キューに登録されました。ログインして進行状況をご確認ください。" },
    CONTRIBUTION_CHANGES_REQUESTED: { subject: "{name}：投稿内容の修正をお願いします", body: "審査担当者から修正依頼があります。ログインして理由を確認し、同じ投稿番号で新しいリビジョンを提出してください。" },
    CONTRIBUTION_APPROVED: { subject: "{name}：投稿が承認されました", body: "投稿は独立審査を通過し承認されました。ログインして公開状況をご確認ください。" },
    CONTRIBUTION_REJECTED: { subject: "{name}：投稿は承認されませんでした", body: "今回の審査では投稿が承認されませんでした。ログインして確認事項をご覧ください。" },
    TEMPLATE_PUBLISHED: { subject: "{name}：新しいテンプレート版が公開されました", body: "審査済みの新しいテンプレート版が公開カタログに掲載されました。安全な入口から詳細をご確認ください。" },
    TEMPLATE_UPDATED: { subject: "{name}：テンプレートの更新版があります", body: "ご利用中の公開テンプレートに新しい版が公開されました。差分を確認してから更新でき、ローカル派生版は自動上書きされません。" },
    TEMPLATE_REVOKED: { subject: "{name}：重要なお知らせ（テンプレート取り下げ）", body: "公開テンプレートが取り下げられ、新規ダウンロードと複製が停止されました。管理画面で影響を確認してください。過去の受領記録は引き続き閲覧できます。" },
    footer: "入口：{link}\nこのメールは自動送信です。返信しないでください。申請書類をメールで送らないでください。",
  },
  es: {
    CASE_SUBMITTED: { subject: "{name}: recibimos tu solicitud", body: "Tu solicitud se ha enviado y recibido. Inicia sesión en el sitio web de tu organización para ver los detalles." },
    NEEDS_INFO: { subject: "{name}: se necesita información adicional", body: "Tu solicitud necesita documentos o información adicional. Inicia sesión en el sitio web de tu organización y abre tu solicitud para ver qué debes añadir." },
    CORRECTION_REMINDER: { subject: "{name}: recordatorio para añadir documentos", body: "Tu solicitud sigue esperando documentos adicionales. Inicia sesión en el sitio web de tu organización para continuar." },
    CASE_ACCEPTED: { subject: "{name}: documentación confirmada como completa", body: "Se ha confirmado que la documentación de tu solicitud está completa. La organización te comunicará su decisión por separado." },
    REVIEW_ASSIGNED: { subject: "{name}: hay una solicitud pendiente de revisión", body: "Una solicitud enviada espera tu revisión. Inicia sesión en el sitio web de tu organización para verla." },
    CONTRIBUTION_RECEIVED: { subject: "{name}: recibimos tu contribución de plantilla", body: "Tu contribución de plantilla o fuente pública entró en la cola de revisión. Inicia sesión para seguir su estado." },
    CONTRIBUTION_CHANGES_REQUESTED: { subject: "{name}: se requieren ajustes en tu contribución", body: "Un revisor solicitó cambios en tu contribución. Inicia sesión para ver los motivos y enviar una nueva revisión con el mismo identificador." },
    CONTRIBUTION_APPROVED: { subject: "{name}: tu contribución fue aprobada", body: "Tu contribución superó la revisión independiente y fue aprobada para su publicación. Inicia sesión para ver el estado." },
    CONTRIBUTION_REJECTED: { subject: "{name}: tu contribución no fue aprobada", body: "Tu contribución no fue aprobada en esta revisión. Inicia sesión para consultar la explicación." },
    TEMPLATE_PUBLISHED: { subject: "{name}: se publicó una nueva versión de plantilla", body: "Una versión verificada de plantilla se publicó en el catálogo público y está disponible para descarga. Accede mediante el enlace seguro." },
    TEMPLATE_UPDATED: { subject: "{name}: hay una actualización de plantilla disponible", body: "Hay una nueva versión disponible para una plantilla pública que sigues. Puedes revisar diferencias antes de actualizar sin sobrescribir tus copias locales." },
    TEMPLATE_REVOKED: { subject: "{name}: aviso importante — plantilla revocada o retirada", body: "Una plantilla pública fue revocada o retirada y se detuvieron nuevas descargas y copias. Inicia sesión para revisar las instancias afectadas; los recibos históricos permanecen disponibles." },
    footer: "Acceso: {link}\nEste mensaje se envió automáticamente. No respondas y no envíes documentos de la solicitud por correo.",
  },
};

/** 语言选择：精确匹配 → 基础语言匹配 → 表单默认语言 → zh-CN。 */
export function resolveLocale(preferred: string | null | undefined, fallback: string | null | undefined = DEFAULT_LOCALE): Locale {
  const tryMatch = (tag: string | null | undefined): Locale | null => {
    if (!tag) return null;
    const t = tag.trim();
    const exact = LOCALES.find((l) => l.toLowerCase() === t.toLowerCase());
    if (exact) return exact;
    const base = (t.split(/[-_]/)[0] ?? "").toLowerCase();
    if (base === "zh") return "zh-CN";
    return LOCALES.find((l) => l === base) ?? null;
  };
  return tryMatch(preferred) ?? tryMatch(fallback) ?? DEFAULT_LOCALE;
}

function interpolate(template: string, vars: Record<string, string>): string {
  // 变量作为普通文本插入，不再次解释其中的花括号。
  return template.replace(/\{(name|link)\}/g, (_, k: string) => vars[k] ?? "");
}

const oneLine = (s: string) => stripControl(s.replace(/[\r\n]+/g, " "), false).trim().slice(0, 120);

/** 只接受 https 机构入口，且不带查询串或片段（避免携带令牌）。 */
export function safeEntryLink(link: string): string {
  const u = new URL(link);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) throw new Error("ENTRY_LINK_NOT_HTTPS");
  if (u.search || u.hash || u.username || u.password) throw new Error("ENTRY_LINK_MUST_NOT_CARRY_TOKENS");
  return u.toString();
}

export interface RenderedMail {
  locale: Locale;
  subject: string;
  text: string;
}

const SENSITIVE_BODY_PATTERNS = [
  /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/, // SSN
  /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/, // CN ID
  /\?[^ \n]*(?:token|secret|code|session|sig|auth)=/i,
];

/** 防御性检查：确保渲染出的邮件标题与正文不含证件号、查询令牌或未替换占位符。 */
export function assertNoSensitiveNotificationContent(rendered: RenderedMail): void {
  const combined = `${rendered.subject}\n${rendered.text}`;
  if (/\{[a-z]+\}/i.test(combined)) {
    throw new Error("UNRESOLVED_NOTIFICATION_PLACEHOLDER");
  }
  for (const re of SENSITIVE_BODY_PATTERNS) {
    if (re.test(combined)) {
      throw new Error("SENSITIVE_CONTENT_IN_NOTIFICATION");
    }
  }
}

export function renderNotification(kind: NotificationKind, locale: Locale, vars: { organizationName: string; entryLink: string }): RenderedMail {
  const tpl = T[locale][kind] as Template;
  const footer = T[locale].footer as string;
  const v = { name: oneLine(vars.organizationName), link: safeEntryLink(vars.entryLink) };
  const rendered: RenderedMail = {
    locale,
    subject: oneLine(interpolate(tpl.subject, v)),
    text: `${interpolate(tpl.body, v)}\n\n${interpolate(footer, v)}`,
  };
  assertNoSensitiveNotificationContent(rendered);
  return rendered;
}

function stripControl(s: string, keepNewline: boolean): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if ((c < 0x20 && !(keepNewline && c === 0x0a)) || c === 0x7f) out += " ";
    else out += ch;
  }
  return out;
}
