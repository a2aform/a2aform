// A2A Form · G05 · 审核工作台页面：待办筛选列表与单据详情（本轮快照、差异、原件、补件、收齐、转派、专员处置、历史）。
import { localizeCorrectionReason } from "../../../../packages/forms/src/correction-reason.ts";
import type { Locale } from "../../../../packages/forms/src/model.ts";
import type { InboxFilter, InboxItem } from "../../../worker/src/staff/review.ts";
import type { ReviewService } from "../../../worker/src/staff/review.ts";
import { badge, esc } from "./html.ts";
import type { Translator } from "./labels.ts";

type Detail = Awaited<ReturnType<ReviewService["submission"]>>;

export function renderInbox(t: Translator, locale: Locale, items: InboxItem[], filter: InboxFilter, nextCursor: string | null, forms: string[]): string {
  const statusLabel = (s: string) => t("status." + s);
  const q = (extra: Record<string, string>) => {
    const p = new URLSearchParams({ lang: locale, ...extra });
    return "/staff/inbox?" + p.toString();
  };
  const opt = (v: string, cur: string | undefined, label: string) => '<option value="' + esc(v) + '"' + (v === (cur ?? "") ? " selected" : "") + ">" + esc(label) + "</option>";
  const rows = items
    .map(
      (i) =>
        "<tr><td><a href=\"/staff/cases/" + esc(i.caseId) + "/submissions/" + esc(i.receiptId) + "?lang=" + locale + '"><span class="mono">' + esc(i.caseId) + "</span></a></td>" +
        "<td>" + esc(i.slug) + "</td><td>" + badge(i.reviewStatus, statusLabel(i.reviewStatus)) +
        (i.escalated ? " " + badge("NEEDS_INFO", t("staff.escalate")) : "") +
        (i.needsManualReview ? " " + badge("NEEDS_INFO", t("staff.reviewRequired")) : "") +
        "</td><td>" + i.round + "</td><td>" + esc(i.submittedAt) + "</td><td>" + i.formVersion + "</td></tr>",
    )
    .join("");
  return (
    "<h1>" + esc(t("review.inbox")) + "</h1>" +
    '<form class="card" method="get" action="/staff/inbox"><input type="hidden" name="lang" value="' + locale + '"><div class="row">' +
    '<div><label for="f-status">' + esc(t("staff.filter.status")) + '</label><select id="f-status" name="status">' +
    opt("", filter.status, t("staff.filter.all")) + opt("SUBMITTED", filter.status, statusLabel("SUBMITTED")) + opt("NEEDS_INFO", filter.status, statusLabel("NEEDS_INFO")) + opt("ACCEPTED", filter.status, statusLabel("ACCEPTED")) +
    "</select></div>" +
    '<div><label for="f-slug">' + esc(t("staff.filter.form")) + '</label><select id="f-slug" name="slug">' + opt("", filter.slug, t("staff.filter.all")) + forms.map((f) => opt(f, filter.slug, f)).join("") + "</select></div>" +
    '<div><label for="f-case">' + esc(t("case.identifier", { caseId: "" }).replace(/[:：]\s*$/, "")) + '</label><input id="f-case" name="caseId" value="' + esc(filter.caseId ?? "") + '"></div>' +
    '<div><label class="check"><input type="checkbox" name="todo" value="1"' + (filter.todo ? " checked" : "") + ">" + esc(t("staff.filter.todo")) + "</label></div>" +
    '<div><button class="btn" type="submit">' + esc(t("staff.filter.apply")) + "</button></div>" +
    "</div></form>" +
    '<div class="card" style="margin-top:16px">' +
    (items.length === 0
      ? '<p class="muted">' + esc(t("staff.empty")) + "</p>"
      : "<table><thead><tr><th scope=\"col\">caseId</th><th scope=\"col\">" + esc(t("staff.filter.form")) + "</th><th scope=\"col\">" + esc(t("staff.filter.status")) + "</th><th scope=\"col\">#</th><th scope=\"col\">UTC</th><th scope=\"col\">formVersion</th></tr></thead><tbody>" + rows + "</tbody></table>") +
    (nextCursor ? '<p><a class="btn secondary" href="' + esc(q({ cursor: nextCursor })) + '">→</a></p>' : "") +
    "</div>"
  );
}

export interface DetailOptions {
  csrf: string;
  locale: Locale;
  reviewers: { id: string; label: string }[];
  idem: () => string;
}

/**
 * Repeated groups leftover: the older server-rendered staff pages showed group answers as
 * "[object Object]". Render each item with its child values instead.
 */
export function formatReviewValue(t: Translator, value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return t("common.none") || "—";
    return value
      .map((item, i) => {
        const title = t("group.itemTitle", { index: i + 1 });
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const parts = Object.entries(item as Record<string, unknown>).map(([ck, cv]) => ck + ": " + scalarText(t, cv));
          return title + " — " + parts.join("; ");
        }
        return title + " — " + scalarText(t, item);
      })
      .join("\n");
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).map(([ck, cv]) => ck + ": " + scalarText(t, cv)).join("; ");
  }
  return value === undefined || value === null ? "" : String(value);
}

function scalarText(t: Translator, v: unknown): string {
  if (v === undefined || v === null || v === "") return "—";
  if (typeof v === "boolean") return t(v ? "common.yes" : "common.no");
  if (typeof v === "object") return formatReviewValue(t, v);
  return String(v);
}

export function renderCaseDetail(t: Translator, d: Detail, o: DetailOptions): string {
  const L = o.locale;
  const hidden = (_action: string) =>
    '<input type="hidden" name="csrf" value="' + esc(o.csrf) + '"><input type="hidden" name="version" value="' + d.version + '"><input type="hidden" name="lang" value="' + L + '"><input type="hidden" name="idem" value="' + esc(o.idem()) + '"><input type="hidden" name="receiptId" value="' + esc(d.snapshot.receiptId) + '">';
  const base = "/staff/cases/" + encodeURIComponent(d.caseId);
  const s = d.snapshot;
  // Values are escaped; pre-wrap keeps the line breaks of multi-line (textarea) values.
  const pre = ' style="white-space:pre-wrap;overflow-wrap:anywhere"';
  const fields = s.fields.map((f) => "<tr><th scope=\"row\">" + esc(f.label) + "</th><td" + pre + ">" + esc(formatReviewValue(t, f.value)) + "</td></tr>").join("");
  const files = s.attachments
    .map(
      (a) =>
        "<li><strong>" + esc(a.label) + "</strong> · " + esc(a.fileName) + " · " +
        (a.readable ? '<a href="' + esc(a.href.replace("/api/v1/cases/", "/staff/files/")) + '" target="_blank" rel="noopener">' + esc(t("staff.openFile")) + "</a>" : '<span class="muted">—</span>') +
        "</li>",
    )
    .join("");
  const findings = s.findings.length
    ? '<ul class="issues">' + s.findings.map((f) => '<li class="' + (f.severity === "blocking" ? "error" : "warning") + '">' + esc(f.label) + " · " + esc(t("issue." + f.code) || f.code) + "</li>").join("") + "</ul>"
    : "";
  const changes = d.changes.length
    ? "<table><thead><tr><th scope=\"col\">" + esc(t("staff.changes")) + "</th><th scope=\"col\">←</th><th scope=\"col\">→</th></tr></thead><tbody>" +
      d.changes.map((c) => "<tr><th scope=\"row\">" + esc(c.key) + "</th><td" + pre + ">" + esc(c.before === undefined || c.before === null ? "—" : formatReviewValue(t, c.before)) + "</td><td" + pre + ">" + esc(c.after === undefined || c.after === null ? "—" : formatReviewValue(t, c.after)) + "</td></tr>").join("") +
      "</tbody></table>"
    : '<p class="muted">' + esc(t("staff.noChanges")) + "</p>";
  const history = d.receipts
    .map((r) => '<li><a href="' + base + "/submissions/" + esc(r.receiptId) + "?lang=" + L + '"' + (r.receiptId === s.receiptId ? ' aria-current="page"' : "") + ">#" + r.round + " · <span class=\"mono\">" + esc(r.receiptId) + "</span> · " + esc(r.submittedAt) + "</a></li>")
    .join("");
  const events = d.history.map((h) => "<li>" + esc(h.at) + " · " + esc(h.action) + (h.reason ? " · " + esc(localizeCorrectionReason(h.reason, L)) : "") + (h.toReviewerId ? " → " + esc(h.toReviewerId) : "") + "</li>").join("");
  const corrections = d.corrections
    .map((c) => "<li>" + esc(c.createdAt) + " · " + esc(c.keys.join(", ")) + " · " + esc(localizeCorrectionReason(c.reason, L)) + " · " + esc(c.state) + (c.resolutionNote ? " · " + esc(c.resolutionNote) : "") + "</li>")
    .join("");
  const escalated = d.corrections.find((c) => c.state === "ESCALATED");

  let actions = "";
  if (d.actions.requestCorrection) {
    actions +=
      '<form class="card" method="post" action="' + base + '/corrections"><h2>' + esc(t("review.request")) + "</h2>" + hidden("corrections") +
      "<fieldset><legend>" + esc(t("staff.correctionKeys")) + "</legend>" +
      d.correctionKeysAllowed.map((k) => '<label class="check"><input type="checkbox" name="keys" value="' + esc(k) + '">' + esc(k) + "</label>").join("") +
      '</fieldset><label for="reason">' + esc(t("review.reason")) + '</label><textarea id="reason" name="reason" maxlength="1000" required></textarea>' +
      '<p><button class="btn secondary" type="submit">' + esc(t("review.request")) + "</button></p></form>";
  }
  if (d.actions.accept) {
    actions +=
      '<form class="card" method="post" action="' + base + '/accept"><h2>' + esc(t("review.accept")) + "</h2>" + hidden("accept") +
      '<p class="muted">' + esc(t("staff.acceptNote")) + '</p><p><button class="btn" type="submit">' + esc(t("review.accept")) + "</button></p></form>";
  }
  if (d.escalated) actions += '<div class="banner attention" role="status">' + esc(t("correction.followUp")) + "</div>";
  if (d.actions.resolveException && escalated) {
    actions +=
      '<form class="card" method="post" action="' + base + '/resolve-exception"><h2>' + esc(t("staff.resolve")) + "</h2>" + hidden("resolve") +
      '<input type="hidden" name="correctionId" value="' + esc(escalated.correctionId) + '"><label for="note">' + esc(t("staff.resolution")) + '</label><textarea id="note" name="note" maxlength="1000" required></textarea>' +
      '<p><button class="btn" type="submit">' + esc(t("staff.resolve")) + "</button></p></form>";
  }
  if (d.actions.assign) {
    actions +=
      '<form class="card" method="post" action="' + base + '/assign"><h2>' + esc(t("staff.assign")) + "</h2>" + hidden("assign") +
      '<label for="reviewerId">' + esc(t("staff.assign")) + '</label><select id="reviewerId" name="reviewerId">' + o.reviewers.map((r) => '<option value="' + esc(r.id) + '">' + esc(r.label) + "</option>").join("") + "</select>" +
      '<label for="assign-reason">' + esc(t("review.reason")) + '</label><input id="assign-reason" name="reason" maxlength="1000" required>' +
      '<p><button class="btn secondary" type="submit">' + esc(t("staff.assign")) + "</button></p></form>";
  }

  return (
    "<h1><span class=\"mono\">" + esc(d.caseId) + "</span> " + badge(d.reviewStatus, t("status." + d.reviewStatus)) + "</h1>" +
    "<p>" + esc(t("staff.round", { round: d.round })) + " · " + esc(t("staff.receipt", { receiptId: s.receiptId })) + " · " + esc(t("staff.lockedVersion", { formVersion: d.formVersion })) +
    " · " + esc(t("staff.assignee")) + ": <span class=\"mono\">" + esc(d.assignee ?? "—") + "</span></p>" +
    (d.status === "ACCEPTED" ? '<div class="banner success" role="status">' + esc(t("status.ACCEPTED")) + "</div>" : "") +
    (s.findings.some((f) => f.code === "REVIEW_REQUIRED") ? '<div class="banner attention" role="status">' + esc(t("staff.reviewRequired")) + "</div>" : "") +
    (s.manualReviewRequested ? '<div class="banner attention" role="status">' + esc(t("staff.manualReview")) + "</div>" : "") +
    '<div class="grid cols"><section class="card" aria-labelledby="facts"><h2 id="facts">' + esc(t("staff.round", { round: d.round })) + "</h2><table><tbody>" + fields + "</tbody></table>" + findings +
    "<h3>" + esc(t("staff.changes")) + "</h3>" + changes + "</section>" +
    '<section class="card" aria-labelledby="files"><h2 id="files">' + esc(t("staff.materials")) + "</h2><ul>" + files + "</ul></section></div>" +
    '<div class="grid cols" style="margin-top:16px">' + actions + "</div>" +
    '<section class="card" style="margin-top:16px" aria-labelledby="hist"><h2 id="hist">' + esc(t("staff.history")) + "</h2><ul>" + history + "</ul><ul>" + corrections + "</ul><ul>" + events + "</ul></section>"
  );
}
