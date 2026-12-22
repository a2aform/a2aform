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
  | "REVIEW_ASSIGNED";

export const NOTIFICATION_KINDS: readonly NotificationKind[] = ["CASE_SUBMITTED", "NEEDS_INFO", "CORRECTION_REMINDER", "CASE_ACCEPTED", "REVIEW_ASSIGNED"];

type Template = { subject: string; body: string };

const T: Record<Locale, Record<NotificationKind | "footer", Template | string>> = {
  "zh-CN": {
    CASE_SUBMITTED: { subject: "{name} 已收到一份申请", body: "您的申请已提交并收到。详情请登录机构网站查看。" },
    NEEDS_INFO: { subject: "{name} 有一条补件通知", body: "您的申请需要补充材料。请登录机构网站，在原申请中查看需要补交的项目。" },
    CORRECTION_REMINDER: { subject: "{name} 提醒您补交材料", body: "您的申请仍在等待补交材料。请登录机构网站继续办理。" },
    CASE_ACCEPTED: { subject: "{name} 已确认材料收齐", body: "您的申请材料已确认收齐。后续审批结果由机构另行通知。" },
    REVIEW_ASSIGNED: { subject: "{name} 有一份待核对的申请", body: "有一份已提交的申请等待您核对。请登录机构网站查看。" },
    footer: "入口：{link}\n本邮件由系统自动发送，请勿直接回复。请勿通过邮件发送申请材料。",
  },
  en: {
    CASE_SUBMITTED: { subject: "{name}: your application was received", body: "Your application has been submitted and received. Sign in to your organization's website to see the details." },
    NEEDS_INFO: { subject: "{name}: more information is needed", body: "Your application needs additional documents or information. Sign in to your organization's website and open your existing application to see what to add." },
    CORRECTION_REMINDER: { subject: "{name}: reminder to add documents", body: "Your application is still waiting for additional documents. Sign in to your organization's website to continue." },
    CASE_ACCEPTED: { subject: "{name}: documents confirmed complete", body: "The documents for your application have been confirmed complete. The organization will notify you separately about its decision." },
    REVIEW_ASSIGNED: { subject: "{name}: an application is ready for review", body: "A submitted application is waiting for your review. Sign in to your organization's website to view it." },
    footer: "Entry: {link}\nThis message was sent automatically. Please do not reply, and do not send application documents by email.",
  },
  ja: {
    CASE_SUBMITTED: { subject: "{name}：申請を受け付けました", body: "申請が提出され、受け付けられました。詳細は所属組織のサイトにログインしてご確認ください。" },
    NEEDS_INFO: { subject: "{name}：追加書類のお願い", body: "申請に追加の書類または情報が必要です。所属組織のサイトにログインし、元の申請から必要な項目をご確認ください。" },
    CORRECTION_REMINDER: { subject: "{name}：追加書類のご提出について", body: "申請は追加書類の提出待ちです。所属組織のサイトにログインして手続きを続けてください。" },
    CASE_ACCEPTED: { subject: "{name}：書類がそろったことを確認しました", body: "申請書類がそろっていることを確認しました。その後の審査結果は組織から別途ご連絡します。" },
    REVIEW_ASSIGNED: { subject: "{name}：確認待ちの申請があります", body: "提出済みの申請が確認をお待ちしています。所属組織のサイトにログインしてご確認ください。" },
    footer: "入口：{link}\nこのメールは自動送信です。返信しないでください。申請書類をメールで送らないでください。",
  },
  es: {
    CASE_SUBMITTED: { subject: "{name}: recibimos tu solicitud", body: "Tu solicitud se ha enviado y recibido. Inicia sesión en el sitio web de tu organización para ver los detalles." },
    NEEDS_INFO: { subject: "{name}: se necesita información adicional", body: "Tu solicitud necesita documentos o información adicional. Inicia sesión en el sitio web de tu organización y abre tu solicitud para ver qué debes añadir." },
    CORRECTION_REMINDER: { subject: "{name}: recordatorio para añadir documentos", body: "Tu solicitud sigue esperando documentos adicionales. Inicia sesión en el sitio web de tu organización para continuar." },
    CASE_ACCEPTED: { subject: "{name}: documentación confirmada como completa", body: "Se ha confirmado que la documentación de tu solicitud está completa. La organización te comunicará su decisión por separado." },
    REVIEW_ASSIGNED: { subject: "{name}: hay una solicitud pendiente de revisión", body: "Una solicitud enviada espera tu revisión. Inicia sesión en el sitio web de tu organización para verla." },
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

export function renderNotification(kind: NotificationKind, locale: Locale, vars: { organizationName: string; entryLink: string }): RenderedMail {
  const tpl = T[locale][kind] as Template;
  const footer = T[locale].footer as string;
  const v = { name: oneLine(vars.organizationName), link: safeEntryLink(vars.entryLink) };
  return { locale, subject: oneLine(interpolate(tpl.subject, v)), text: `${interpolate(tpl.body, v)}\n\n${interpolate(footer, v)}` };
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
