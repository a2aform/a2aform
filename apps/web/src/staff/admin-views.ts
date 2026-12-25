// A2A Form · G05 · 表单管理页面：列表与新建、字段与规则及四语内容配置、发布前检查、预览、发布、暂停、分享链接与二维码。
import { LOCALES, type FieldDefinition, type FormDraft, type Locale } from "../../../../packages/forms/src/model.ts";
import type { DefinitionIssue } from "../../../../packages/forms/src/validate.ts";
import type { PreviewScenario, PublishCheck } from "../../../../packages/forms/src/publish.ts";
import { esc } from "./html.ts";
import type { Translator } from "./labels.ts";

const loc = (text: Partial<Record<Locale, string>> | undefined, l: Locale) => esc(text?.[l] ?? "");

export function renderFormList(t: Translator, L: Locale, forms: { slug: string; latestVersion: number; acceptingNew: boolean; title: Partial<Record<Locale, string>> }[], csrf: string, idem: () => string): string {
  return (
    "<h1>" + esc(t("staff.forms")) + "</h1>" +
    '<div class="card"><table><thead><tr><th scope="col">' + esc(t("staff.forms")) + '</th><th scope="col">formVersion</th><th scope="col">' + esc(t("staff.filter.status")) + "</th></tr></thead><tbody>" +
    forms
      .map(
        (f) =>
          '<tr><td><a href="/staff/forms/' + esc(f.slug) + "?lang=" + L + '">' + esc(f.title[L] ?? f.slug) + '</a> <span class="muted mono">/f/' + esc(f.slug) + "</span></td><td>" + f.latestVersion + "</td><td>" +
          (f.latestVersion === 0 ? "—" : f.acceptingNew ? "●" : esc(t("publish.paused"))) + "</td></tr>",
      )
      .join("") +
    "</tbody></table></div>" +
    '<form class="card" style="margin-top:16px" method="post" action="/staff/forms"><h2>' + esc(t("publish.new")) + "</h2>" +
    '<input type="hidden" name="csrf" value="' + esc(csrf) + '"><input type="hidden" name="lang" value="' + L + '"><input type="hidden" name="idem" value="' + esc(idem()) + '">' +
    '<label for="tpl">' + esc(t("publish.template")) + '</label><select id="tpl" name="template"><option value="relocation">relocation</option><option value="blank">blank</option></select>' +
    '<label for="slug">slug</label><input id="slug" name="slug" pattern="[a-z0-9][a-z0-9-]{0,79}" required>' +
    '<p><button class="btn" type="submit">' + esc(t("publish.new")) + "</button></p></form>"
  );
}

function issuesList(issues: DefinitionIssue[]): string {
  if (issues.length === 0) return '<p class="muted">✓</p>';
  return '<ul class="issues">' + issues.map((i) => '<li class="' + i.severity + '"><span class="mono">' + esc(i.code) + "</span> · " + esc(i.path) + (i.locale ? " · " + esc(i.locale) : "") + (i.key ? " · " + esc(i.key) : "") + (i.detail ? " · " + esc(i.detail) : "") + "</li>").join("") + "</ul>";
}

export interface EditorOptions {
  csrf: string;
  locale: Locale;
  idem: () => string;
  slug: string;
  draftRevision: number;
  draft: FormDraft;
  latestVersion: number;
  acceptingNew: boolean;
  channels: { web: boolean; mcp: boolean; a2a: boolean };
  publishCheck: PublishCheck;
  share?: { url: string };
  affectedOlderCases: number;
}

export function renderEditor(t: Translator, o: EditorOptions): string {
  const d = o.draft;
  const L = o.locale;
  const action = "/staff/forms/" + encodeURIComponent(o.slug);
  const hidden = () =>
    '<input type="hidden" name="csrf" value="' + esc(o.csrf) + '"><input type="hidden" name="lang" value="' + L + '"><input type="hidden" name="idem" value="' + esc(o.idem()) + '"><input type="hidden" name="draftRevision" value="' + o.draftRevision + '">';
  const langInputs = (name: string, text: Partial<Record<Locale, string>> | undefined, area = false) =>
    '<div class="row">' +
    LOCALES.map(
      (l) =>
        '<div><label for="' + esc(name + "-" + l) + '" lang="' + l + '">' + l + '</label>' +
        (area
          ? '<textarea id="' + esc(name + "-" + l) + '" name="' + esc(name + "." + l) + '" lang="' + l + '">' + loc(text, l) + "</textarea>"
          : '<input id="' + esc(name + "-" + l) + '" name="' + esc(name + "." + l) + '" lang="' + l + '" value="' + loc(text, l) + '">') +
        "</div>",
    ).join("") +
    "</div>";
  const types = ["text", "textarea", "date", "number", "boolean", "select", "attachment"];
  const fieldRows = d.fields
    .map((f: FieldDefinition, i) => {
      const p = "field." + i + ".";
      return (
        '<fieldset><legend class="mono">' + esc(f.key) + "</legend>" +
        '<div class="row"><div><label for="' + p + 'key">key</label><input id="' + p + 'key" name="' + p + 'key" value="' + esc(f.key) + '"></div>' +
        '<div><label for="' + p + 'type">type</label><select id="' + p + 'type" name="' + p + 'type">' + types.map((x) => '<option' + (x === f.type ? " selected" : "") + ">" + x + "</option>").join("") + "</select></div></div>" +
        '<label class="check"><input type="checkbox" name="' + p + 'required"' + (f.required ? " checked" : "") + ">required</label>" +
        '<label class="check"><input type="checkbox" name="' + p + 'webOnly"' + (f.webOnly ? " checked" : "") + ">webOnly</label>" +
        '<label class="check"><input type="checkbox" name="' + p + 'pasteAllowed"' + (f.pasteAllowed ? " checked" : "") + ">pasteAllowed</label>" +
        '<div class="row"><div><label for="' + p + 'vwkey">visibleWhen.key</label><input id="' + p + 'vwkey" name="' + p + 'vwkey" value="' + esc(f.visibleWhen?.key ?? "") + '"></div>' +
        '<div><label for="' + p + 'vweq">visibleWhen.equals</label><input id="' + p + 'vweq" name="' + p + 'vweq" value="' + esc(f.visibleWhen ? String(f.visibleWhen.equals) : "") + '"></div></div>' +
        (f.type === "attachment"
          ? '<input type="hidden" name="' + p + 'maxBytes" value="' + esc(f.maxBytes ?? 10485760) + '"><input type="hidden" name="' + p + 'media" value="' + esc((f.acceptedMediaTypes ?? []).join(",")) + '">'
          : "") +
        (f.options ? '<input type="hidden" name="' + p + 'options" value="' + esc(JSON.stringify(f.options)) + '">' : "") +
        "<label>label</label>" + langInputs(p + "label", f.label) +
        "<label>help</label>" + langInputs(p + "help", f.help) +
        '<label class="check"><input type="checkbox" name="' + p + 'remove">✕</label>' +
        "</fieldset>"
      );
    })
    .join("");
  const rules = d.rules
    .map(
      (r, i) =>
        "<tr><td>" + esc(r.op) + '</td><td class="mono">' + esc(r.keys.join(", ")) + "</td><td>" + esc(r.code) + "</td><td>" + esc(ruleParams(r)) +
        '</td><td><label class="check"><input type="checkbox" name="rule.' + i + '.remove">✕</label><input type="hidden" name="rule.' + i + '.json" value="' + esc(JSON.stringify(r)) + '"></td></tr>',
    )
    .join("");

  return (
    "<h1>" + esc(d.title[L] ?? o.slug) + ' <span class="muted mono">/f/' + esc(o.slug) + "</span></h1>" +
    "<p>" + esc(t("publish.currentVersion", { formVersion: o.latestVersion })) + " · draftRevision " + o.draftRevision + " · " + esc(t("publish.affected", { count: o.affectedOlderCases })) +
    (o.acceptingNew ? "" : ' · <span class="badge attention">' + esc(t("publish.paused")) + "</span>") + "</p>" +
    '<form method="post" action="' + action + '/draft" class="card"><h2>' + esc(t("staff.forms")) + "</h2>" + hidden() +
    '<div class="row"><div><label for="visibility">visibility</label><select id="visibility" name="visibility"><option value="public"' + (d.visibility === "public" ? " selected" : "") + '>public</option><option value="private"' + (d.visibility === "private" ? " selected" : "") + ">private</option></select></div>" +
    '<div><label for="defaultLanguage">defaultLanguage</label><select id="defaultLanguage" name="defaultLanguage">' + LOCALES.map((l) => "<option" + (l === d.defaultLanguage ? " selected" : "") + ">" + l + "</option>").join("") + "</select></div>" +
    '<div><label for="retentionDays">retentionDays</label><input id="retentionDays" name="retentionDays" type="number" min="1" value="' + esc(d.retentionDays ?? "") + '"></div></div>' +
    '<label for="allowedApplicants">allowedApplicants</label><input id="allowedApplicants" name="allowedApplicants" value="' + esc(d.allowedApplicants.join(", ")) + '">' +
    "<label>title</label>" + langInputs("title", d.title) +
    "<label>recipient</label>" + langInputs("recipient", d.recipient) +
    "<label>purpose</label>" + langInputs("purpose", d.purpose, true) +
    "<label>contact</label>" + langInputs("contact", d.contact) +
    '<label class="check"><input type="checkbox" name="allowManualReview"' + (d.allowManualReview ? " checked" : "") + ">allowManualReview</label>" +
    '<div class="row"><div><label for="rev">defaultReviewerId</label><input id="rev" name="defaultReviewerId" value="' + esc(d.reviewGroup.defaultReviewerId ?? "") + '"></div>' +
    '<div><label for="spec">specialistId</label><input id="spec" name="specialistId" value="' + esc(d.reviewGroup.specialistId ?? "") + '"></div></div>' +
    "<h3>fields</h3>" + fieldRows +
    '<fieldset><legend>+</legend><div class="row"><div><label for="new-key">key</label><input id="new-key" name="new.key"></div><div><label for="new-type">type</label><select id="new-type" name="new.type">' + types.map((x) => "<option>" + x + "</option>").join("") + "</select></div></div></fieldset>" +
    '<h3>rules</h3><table><tbody>' + rules + "</tbody></table>" +
    '<fieldset><legend>+</legend><div class="row"><div><label for="nr-op">op</label><select id="nr-op" name="newRule.op"><option value="">—</option><option>dateOrder</option><option>allowedEvidence</option><option>matchingDocumentNumber</option><option>allPartiesSigned</option><option>required</option><option>format</option><option>length</option><option>numericRange</option><option>pattern</option><option>compare</option><option>requiredWhen</option><option>attachmentMatchesField</option></select></div>' +
    '<div><label for="nr-keys">keys</label><input id="nr-keys" name="newRule.keys"></div><div><label for="nr-code">code</label><input id="nr-code" name="newRule.code"></div><div><label for="nr-acc">accepts</label><input id="nr-acc" name="newRule.accepts"></div></div>' +
    '<div class="row" data-testid="generic-rule-params"><div><label for="nr-format">format</label><select id="nr-format" name="newRule.format"><option value="">—</option><option>email</option><option>phone</option><option>idNumber</option></select></div>' +
    '<div><label for="nr-minlen">minLength</label><input id="nr-minlen" name="newRule.minLength" type="number" min="0"></div><div><label for="nr-maxlen">maxLength</label><input id="nr-maxlen" name="newRule.maxLength" type="number" min="0"></div>' +
    '<div><label for="nr-min">min</label><input id="nr-min" name="newRule.min" type="number" step="any"></div><div><label for="nr-max">max</label><input id="nr-max" name="newRule.max" type="number" step="any"></div>' +
    '<div><label for="nr-pattern">pattern</label><input id="nr-pattern" name="newRule.pattern" maxlength="120"></div>' +
    '<div><label for="nr-compare">compare</label><select id="nr-compare" name="newRule.compare"><option value="">—</option><option>eq</option><option>neq</option><option>lt</option><option>lte</option><option>gt</option><option>gte</option></select></div>' +
    '<div><label for="nr-whenkey">when.key</label><input id="nr-whenkey" name="newRule.whenKey"></div><div><label for="nr-wheneq">when.equals</label><input id="nr-wheneq" name="newRule.whenEquals"></div></div></fieldset>' +
    '<label for="manualReviewFieldKey">manualReviewFieldKey</label><select id="manualReviewFieldKey" name="manualReviewFieldKey"><option value="">—</option>' + d.fields.filter((f) => f.type === "attachment").map((f) => "<option" + (d.manualReviewFieldKey === f.key ? " selected" : "") + ">" + esc(f.key) + "</option>").join("") + "</select>" +
    '<p><button class="btn" type="submit">💾</button></p></form>' +

    '<section class="card" style="margin-top:16px"><h2>' + esc(t("publish.checks")) + "</h2>" + issuesList(o.publishCheck.issues) +
    "<ul>" + o.publishCheck.checks.map((c) => "<li>" + (c.ok ? "✓" : "✗") + " " + esc(c.name) + "</li>").join("") + "</ul>" +
    '<div class="row"><form method="post" action="' + action + '/preview">' + hidden() + '<button class="btn secondary" type="submit">' + esc(t("publish.preview")) + "</button></form>" +
    '<form method="post" action="' + action + '/publish">' + hidden() + '<button class="btn" type="submit"' + (o.publishCheck.ok ? "" : " disabled") + ">" + esc(t("publish.release")) + "</button></form>" +
    '<form method="post" action="' + action + (o.acceptingNew ? "/pause" : "/resume") + '">' + hidden() + '<button class="btn secondary" type="submit"' + (o.latestVersion ? "" : " disabled") + ">" + esc(t(o.acceptingNew ? "publish.pause" : "publish.resume")) + "</button></form></div>" +
    '<h3>' + esc(t("publish.channels")) + "</h3>" +
    (["mcp", "a2a"] as const)
      .map(
        (ch) =>
          '<form method="post" action="' + action + '/channels" class="row">' + hidden() + '<input type="hidden" name="channel" value="' + ch + '"><input type="hidden" name="enabled" value="' + (o.channels[ch] ? "false" : "true") + '"><span>' + ch + ": " + (o.channels[ch] ? "✓" : "✗") + '</span><button class="btn secondary" type="submit">' + ch + " " + (o.channels[ch] ? "✗" : "✓") + "</button></form>",
      )
      .join("") +
    "</section>" +
    (o.share
      ? '<section class="card" style="margin-top:16px"><h2>' + esc(t("publish.share")) + '</h2><p><a class="mono" href="' + esc(o.share.url) + '">' + esc(o.share.url) + '</a></p><div class="qr" aria-label="' + esc(t("publish.qr")) + '"><img alt="' + esc(t("publish.qr") + ": " + o.share.url) + '" src="/staff/forms/' + encodeURIComponent(o.slug) + '/qr.svg" width="222" height="222"></div></section>'
      : "")
  );
}

export function renderPreview(t: Translator, L: Locale, slug: string, scenarios: PreviewScenario[], issues: DefinitionIssue[]): string {
  const byLocale = LOCALES.map((l) => {
    const list = scenarios.filter((s) => s.locale === l);
    if (list.length === 0) return "";
    return (
      '<section class="card" lang="' + l + '"><h2>' + l + " · " + esc(list[0]!.manifest.title) + "</h2><p class=\"muted\">" + esc(list[0]!.manifest.recipient) + " · " + esc(list[0]!.manifest.purpose) + "</p>" +
      list
        .map(
          (s) =>
            "<h3>" + esc(s.name) + "</h3><ul>" +
            s.manifest.fields
              .map((f) => {
                const v = f.type === "attachment" ? s.sample.attachments[f.key] : s.sample.fields[f.key];
                const issue = s.sample.issues.find((i) => i.key === f.key);
                return "<li>" + esc(f.label) + ": " + esc(v ?? "—") + (issue ? ' <span class="badge ' + (issue.severity === "blocking" ? "attention" : "attention") + '">' + esc(issue.code) + "</span>" : "") + "</li>";
              })
              .join("") +
            "</ul>",
        )
        .join("") +
      '<h3>rules</h3><ul data-testid="preview-rules">' +
      list[0]!.manifest.rules.map((r) => "<li><span class=\"mono\">" + esc(r.op) + "</span> " + esc(r.keys.join(", ")) + " · " + esc(r.code) + (ruleParams(r) ? " · " + esc(ruleParams(r)) : "") + "</li>").join("") +
      "</ul></section>"
    );
  }).join("");
  return (
    "<h1>" + esc(t("publish.preview")) + ' <span class="muted mono">/f/' + esc(slug) + "</span></h1>" +
    '<p><a href="/staff/forms/' + encodeURIComponent(slug) + "?lang=" + L + '">←</a></p>' +
    issuesList(issues) +
    '<div class="grid cols">' + byLocale + "</div>"
  );
}

/** 后台规则表中展示通用规则参数。 */
export function ruleParams(r: FormDraft["rules"][number]): string {
  const parts: string[] = [...(r.accepts ?? [])];
  if (r.format) parts.push("format=" + r.format);
  if (r.minLength !== undefined) parts.push("minLength=" + r.minLength);
  if (r.maxLength !== undefined) parts.push("maxLength=" + r.maxLength);
  if (r.min !== undefined) parts.push("min=" + r.min);
  if (r.max !== undefined) parts.push("max=" + r.max);
  if (r.pattern !== undefined) parts.push("pattern=" + r.pattern);
  if (r.compare) parts.push("compare=" + r.compare);
  if (r.when) parts.push("when " + r.when.key + "=" + String(r.when.equals));
  return parts.join(", ");
}
