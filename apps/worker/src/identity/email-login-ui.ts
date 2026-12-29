import type { Locale } from "../../../../packages/adapters/identity/src/index.ts";

export const emailCopy = {
  "zh-CN": {
    login: "登录 A2A Form", label: "电子邮箱", send: "获取验证码",
    enter: "查看你的邮箱", code: "8 位验证码", verify: "登录", restart: "重发或更换邮箱",
    hint: "请在 10 分钟内输入验证码。不要把验证码发给 AI 或其他人。",
    subject: "A2A Form 登录验证码", note: "如果你没有请求登录，请忽略此邮件。",
    invalid: "验证码无效或已过期，请重试。", limited: "尝试次数过多，请稍后再试。",
    badAddress: "请检查邮箱地址。", unavailable: "暂时无法登录，请稍后重试。",
    security: "请重新打开登录页，完成验证后再试。",
  },
  en: {
    login: "Sign in to A2A Form", label: "Email address", send: "Send code",
    enter: "Check your email", code: "8-digit code", verify: "Sign in", restart: "Resend or change email",
    hint: "Enter your code within 10 minutes. Never share it with your AI or anyone else.",
    subject: "Your A2A Form sign-in code", note: "If you didn't request this code, ignore this message.",
    invalid: "That code is incorrect or expired. Try again.", limited: "Too many attempts. Try again later.",
    badAddress: "Check your email address.", unavailable: "Sign-in is temporarily unavailable. Please try again later.",
    security: "Reopen the sign-in page and complete verification to continue.",
  },
  ja: {
    login: "A2A Form にログイン", label: "メールアドレス", send: "確認コードを送る",
    enter: "メールを確認してください", code: "8 桁の確認コード", verify: "ログイン", restart: "再送またはメールアドレスの変更",
    hint: "10 分以内に入力してください。コードは AI や他の人に共有しないでください。",
    subject: "A2A Form のログイン確認コード", note: "心当たりがない場合はこのメールを無視してください。",
    invalid: "コードが無効または期限切れです。もう一度お試しください。", limited: "試行回数が多すぎます。しばらくしてからお試しください。",
    badAddress: "メールアドレスを確認してください。", unavailable: "現在ログインできません。しばらくしてからお試しください。",
    security: "ログインページを開き直し、認証を完了してください。",
  },
  es: {
    login: "Accede a A2A Form", label: "Correo electrónico", send: "Enviar código",
    enter: "Revisa tu correo", code: "Código de 8 dígitos", verify: "Acceder", restart: "Reenviar o cambiar de correo",
    hint: "Introduce el código en 10 minutos. No lo compartas con tu IA ni con nadie más.",
    subject: "Tu código de acceso a A2A Form", note: "Si no lo solicitaste, ignora este mensaje.",
    invalid: "El código no es válido o ha caducado. Inténtalo de nuevo.", limited: "Demasiados intentos. Vuelve a intentarlo más tarde.",
    badAddress: "Comprueba tu correo electrónico.", unavailable: "No se puede acceder en este momento. Inténtalo más tarde.",
    security: "Vuelve a abrir la página de acceso y completa la verificación.",
  },
};

export const csrfCookie = "__Host-a2aform-email-csrf";
export const mailboxCookie = "__Host-a2aform-email";
export const privateCookie = (name: string, value: string) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${value ? 600 : 0}`;
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function emailForm(options: {
  locale: Locale; returnTo: string; csrf: string; mailbox?: string; siteKey?: string;
}, status = 200, error?: "invalid" | "limited" | "badAddress" | "unavailable" | "security", retryAfter?: number): Response {
  const {locale, returnTo, csrf, mailbox, siteKey} = options;
  const t = emailCopy[locale];
  const title = mailbox ? t.enter : t.login;
  const turnstile = !mailbox && !!siteKey;
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8", "content-language": locale, "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" +
      (turnstile ? "; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com" : ""),
    "referrer-policy": "same-origin", "x-content-type-options": "nosniff",
  });
  if (retryAfter) headers.set("retry-after", String(retryAfter));
  headers.append("set-cookie", privateCookie(csrfCookie, csrf));
  if (mailbox) headers.append("set-cookie", privateCookie(mailboxCookie, encodeURIComponent(mailbox)));
  const back = "/auth/login?" + new URLSearchParams({lang: locale, returnTo});
  return new Response(`<!doctype html><html lang="${locale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
${turnstile ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
<style>
body{font:1rem/1.55 system-ui,sans-serif;color:#19342b;background:#fbfcfa;margin:0}
main{max-width:23rem;margin:clamp(3rem,18vh,11rem) auto;padding:0 1.5rem}
h1{font-size:1.75rem;line-height:1.25;letter-spacing:-.02em}p{color:#4a6058}p[role=alert]{color:#983416}
label{font-weight:600}input,button{display:block;box-sizing:border-box;font:inherit;padding:.8rem;width:100%;border-radius:.65rem}
input{margin:.4rem 0 1rem;border:1px solid #788f84}button{background:#2c624f;color:white;border:0;cursor:pointer;font-weight:600}
a{color:#2c624f}input[inputmode=numeric]{letter-spacing:.22em}
:focus-visible{outline:3px solid #367e67;outline-offset:3px}
</style></head><body><main><h1>${title}</h1>
${mailbox ? `<p id="hint">${t.hint}</p>` : ""}
${error ? `<p role="alert">${t[error]}</p>` : ""}
<form method="post" action="/auth/email/${mailbox ? "verify" : "send"}">
<input type="hidden" name="csrf" value="${csrf}">
<input type="hidden" name="returnTo" value="${escape(returnTo)}">
<input type="hidden" name="lang" value="${locale}">
${mailbox ? `<label for="code">${t.code}</label>
<input id="code" type="text" name="code" aria-describedby="hint" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" maxlength="8" required autofocus>`
: `<label for="email">${t.label}</label>
<input id="email" type="email" name="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" required autofocus>`}
${turnstile ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}" data-action="login" data-size="flexible"></div>` : ""}
<button type="submit">${mailbox ? t.verify : t.send}</button></form>
${mailbox ? `<p><a href="${escape(back)}">${t.restart}</a></p>` : ""}
</main></body></html>`, { status, headers });
}
