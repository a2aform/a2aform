// A2A Form · G05 · 后台页面的安全 HTML 输出。所有动态文本都经过转义，表单文字与经办留言一律按数据处理。
import type { Locale } from "../../../../packages/forms/src/model.ts";

export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export const LANG_NAMES: Record<Locale, string> = { "zh-CN": "简体中文", en: "English", ja: "日本語", es: "Español" };

export interface PageOptions {
  locale: Locale;
  title: string;
  org: string;
  nav: { href: string; label: string }[];
  body: string;
  notice?: { tone: "info" | "success" | "attention" | "danger"; text: string };
  currentPath: string;
  skipLabel: string;
  langLabel: string;
}

/** 页面骨架。G04 的 AppShell 合并后可替换此处的外壳，内容区结构保持不变。 */
export function page(o: PageOptions): string {
  const langLinks = (Object.keys(LANG_NAMES) as Locale[])
    .map((l) => {
      const u = new URL(o.currentPath, "https://local.invalid");
      u.searchParams.set("lang", l);
      return '<a href="' + esc(u.pathname + u.search) + '" lang="' + l + '"' + (l === o.locale ? ' aria-current="true"' : "") + ">" + esc(LANG_NAMES[l]) + "</a>";
    })
    .join(" ");
  return (
    "<!doctype html><html lang=\"" + o.locale + "\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<meta name=\"robots\" content=\"noindex\"><title>" + esc(o.title) + "</title><link rel=\"stylesheet\" href=\"/staff/staff.css\"></head><body>" +
    '<a class="skip" href="#main">' + esc(o.skipLabel) + "</a>" +
    '<header class="top"><span class="org">' + esc(o.org) + "</span><nav aria-label=\"" + esc(o.title) + "\">" +
    o.nav.map((n) => '<a href="' + esc(n.href) + '">' + esc(n.label) + "</a>").join("") +
    '</nav><nav class="langs" aria-label="' + esc(o.langLabel) + '">' + langLinks + "</nav></header>" +
    '<main id="main" tabindex="-1">' +
    (o.notice ? '<div class="banner ' + o.notice.tone + '" role="' + (o.notice.tone === "danger" ? "alert" : "status") + '">' + esc(o.notice.text) + "</div>" : "") +
    o.body +
    "</main></body></html>"
  );
}

export function badge(status: string, label: string): string {
  const tone = status === "ACCEPTED" ? "success" : status === "SUBMITTED" ? "info" : status === "NEEDS_INFO" ? "attention" : "muted";
  return '<span class="badge ' + tone + '"><span aria-hidden="true">' + (({ success: "✓", info: "●", attention: "!", muted: "·" } as Record<string, string>)[tone]) + "</span> " + esc(label) + "</span>";
}
