import type { Locale } from "../../../../packages/adapters/identity/src/index.ts";

export interface AnonymousModeNotice {
  title: string;
  body: string;
  linkWarning: string;
}

/**
 * AF-042: Four-locale anonymous session notice explaining that anonymous drafts/receipts
 * are isolated to the current browser and cannot be recovered across devices or shared via link.
 */
export const ANONYMOUS_MODE_NOTICES: Readonly<Record<Locale, AnonymousModeNotice>> = {
  "zh-CN": {
    title: "当前处于匿名填写模式",
    body: "草稿和提交回执仅保存在当前浏览器的隔离会话中，更换设备或清除 Cookie 后无法找回。",
    linkWarning: "复制或分享此表单链接不会传递您的身份、草稿或回执。",
  },
  en: {
    title: "Anonymous Mode",
    body: "Your draft and receipt are tied to this browser session only and cannot be recovered across devices.",
    linkWarning: "Copying or sharing this form link does not share your identity, draft, or receipt.",
  },
  ja: {
    title: "匿名入力モード",
    body: "下書きと受付控はこのブラウザの独立セッションにのみ紐づき、別の端末では復元できません。",
    linkWarning: "フォームのリンクをコピー・共有しても、本人確認情報・下書き・受付控は共有されません。",
  },
  es: {
    title: "Modo anónimo",
    body: "Su borrador y recibo están vinculados solo a esta sesión del navegador y no se pueden recuperar en otros dispositivos.",
    linkWarning: "Copiar o compartir el enlace del formulario no transfiere su identidad, borrador ni recibo.",
  },
};

export function getAnonymousModeNotice(locale: Locale): AnonymousModeNotice {
  return ANONYMOUS_MODE_NOTICES[locale] ?? ANONYMOUS_MODE_NOTICES["zh-CN"];
}
