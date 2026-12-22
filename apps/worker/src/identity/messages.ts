import type { Locale } from "../../../../packages/adapters/identity/src/index.ts";

const MESSAGES: Record<string, Record<Locale, string>> = {
  AUTHENTICATION_REQUIRED: {
    "zh-CN": "请先登录本机构账号后再继续。",
    en: "Please sign in with your organization account to continue.",
    ja: "続行するには組織アカウントでサインインしてください。",
    es: "Inicie sesión con su cuenta de la organización para continuar.",
  },
  WEB_SESSION_REQUIRED: {
    "zh-CN": "此操作仅允许在本人登录的网页浏览器中完成。",
    en: "This action can only be completed in your own signed-in web browser.",
    ja: "この操作はご本人がサインインしたウェブブラウザでのみ完了できます。",
    es: "Esta acción solo puede completarse en su propio navegador web con sesión iniciada.",
  },
  FORM_ACCESS_DENIED: {
    "zh-CN": "您无权访问此私有表单。",
    en: "You do not have permission to access this private form.",
    ja: "この非公開フォームにアクセスする権限がありません。",
    es: "No tiene permiso para acceder a este formulario privado.",
  },
  FORBIDDEN: {
    "zh-CN": "您无权执行此操作。",
    en: "You do not have permission to perform this action.",
    ja: "この操作を実行する権限がありません。",
    es: "No tiene permiso para realizar esta acción.",
  },
  INSUFFICIENT_SCOPE: {
    "zh-CN": "当前助手授权范围不足，请重新授权或在网页中办理。",
    en: "The assistant authorization lacks the required scope. Re-authorize or continue in the browser.",
    ja: "アシスタントの認可範囲が不足しています。再認可するかブラウザで続行してください。",
    es: "La autorización del asistente no tiene el alcance necesario. Vuelva a autorizar o continúe en el navegador.",
  },
  GRANT_FORM_MISMATCH: {
    "zh-CN": "当前助手授权未包含此表单。",
    en: "This assistant authorization does not cover the requested form.",
    ja: "このアシスタント認可は対象フォームを含んでいません。",
    es: "Esta autorización del asistente no cubre el formulario solicitado.",
  },
  GRANT_REVOKED: {
    "zh-CN": "助手授权已撤销或过期，请重新授权。",
    en: "Assistant authorization has been revoked or expired. Please re-authorize.",
    ja: "アシスタント認可は取り消されたか期限切れです。再度認可してください。",
    es: "La autorización del asistente fue revocada o expiró. Vuelva a autorizar.",
  },
  WEB_ONLY_FIELD_FORBIDDEN: {
    "zh-CN": "该字段仅允许本人在网页中填写或查看。",
    en: "This field can only be entered or viewed by you on the webpage.",
    ja: "この項目はご本人がウェブページ上でのみ入力・閲覧できます。",
    es: "Este campo solo puede ser ingresado o visto por usted en la página web.",
  },
  TENANT_ISOLATION_VIOLATION: {
    "zh-CN": "禁止跨机构访问数据。",
    en: "Cross-organization access is forbidden.",
    ja: "異なる組織間のデータアクセスは禁止されています。",
    es: "Se prohíbe el acceso entre organizaciones.",
  },
  HOST_NOT_VERIFIED: {
    "zh-CN": "当前访问域名未完成机构验证。",
    en: "This hostname is not verified for any active organization.",
    ja: "このホスト名は有効な組織として検証されていません。",
    es: "Este nombre de host no está verificado para ninguna organización activa.",
  },
  SERVICE_UNCONFIGURED: {
    "zh-CN": "所需安全验证服务尚未配置，当前操作已暂停。",
    en: "Required security service is not configured; this action is paused.",
    ja: "必要なセキュリティサービスが未構成のため、この操作は一時停止されています。",
    es: "El servicio de seguridad requerido no está configurado; esta acción está pausada.",
  },
};

export function localizeIdentityError(
  code: string,
  locale: Locale,
  fallbackMessage: string,
): string {
  const entry = MESSAGES[code];
  if (!entry) return fallbackMessage;
  return entry[locale] ?? entry["zh-CN"] ?? fallbackMessage;
}
