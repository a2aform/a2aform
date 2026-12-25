// AF-055：附件的共享范围、使用目的与收件方在所有页面与代理回包中来自同一份锁定表单版本。
// 仅网页材料（webOnly）不出现在代理可见的描述中。描述不含 object_key、文件内容或下载直链。

export type Surface = "GRANT_CARD" | "UPLOAD_PROMPT" | "PRECHECK_LIST" | "CONFIRMATION_PREVIEW" | "REVIEW_SNAPSHOT" | "AGENT_RESPONSE";
export type Channel = "WEB" | "REVIEW" | "MCP" | "A2A";

import { parseAttachmentFieldKey } from "./upload.ts";

export interface LockedFormForSharing {
  formVersion: number;
  recipient: string;
  purpose: string;
  fields: {
    key: string;
    type: string;
    webOnly: boolean;
    label?: string;
    fields?: { key: string; type: string; webOnly: boolean; label?: string }[];
  }[];
}

export interface AttachmentDescriptor {
  key: string;
  attachmentId: string;
  fileName: string;
  formVersion: number;
  recipient: string;
  purpose: string;
  /** 收件方将收到附件完整内容。 */
  sharedContent: "FULL_FILE";
  webOnly: boolean;
  /** 该材料是否允许助手代传。 */
  agentUploadAllowed: boolean;
}

function resolveAttachmentFieldSpec(
  fields: LockedFormForSharing["fields"],
  attachmentKey: string,
): { type: string; webOnly: boolean } | null {
  const direct = fields.find((x) => x.key === attachmentKey);
  if (direct) return direct;
  const parsed = parseAttachmentFieldKey(attachmentKey);
  if (!parsed?.groupKey || !parsed.childKey) return null;
  const group = fields.find((x) => x.key === parsed.groupKey && x.type === "group");
  if (!group?.fields) return null;
  const child = group.fields.find((c) => c.key === parsed.childKey);
  if (!child) return null;
  return { type: child.type, webOnly: group.webOnly || child.webOnly };
}

export function describeAttachments(
  form: LockedFormForSharing,
  attachments: { key: string; attachmentId: string; fileName: string }[],
  surface: Surface,
  channel: Channel,
): AttachmentDescriptor[] {
  const agentVisible = surface === "AGENT_RESPONSE" || channel === "MCP" || channel === "A2A";
  const out: AttachmentDescriptor[] = [];
  for (const a of attachments) {
    const f = resolveAttachmentFieldSpec(form.fields, a.key);
    if (!f || f.type !== "attachment") continue;
    if (agentVisible && f.webOnly) continue;
    out.push({
      key: a.key,
      attachmentId: a.attachmentId,
      fileName: a.fileName,
      formVersion: form.formVersion,
      recipient: form.recipient,
      purpose: form.purpose,
      sharedContent: "FULL_FILE",
      webOnly: f.webOnly,
      agentUploadAllowed: !f.webOnly,
    });
  }
  return out;
}

/** 所有界面上同一附件的共享三元组必须一致。 */
export function sharingTuple(d: AttachmentDescriptor) {
  return `${d.formVersion}|${d.recipient}|${d.purpose}|${d.sharedContent}`;
}
