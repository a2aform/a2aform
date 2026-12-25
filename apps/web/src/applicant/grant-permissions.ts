import type { AgentGrant } from "./types";

/**
 * Whether a grant may change fields / upload attachments.
 *
 * A grant whose scopes are unknown (mock client) keeps the full-grant labels. A grant that
 * reports its scopes only claims what those scopes allow: editing fields needs "case.write",
 * uploading attachments needs "attachment.write". A read-only grant (form.read, case.read)
 * therefore must not be displayed as allowed to edit or upload.
 */
export function grantPermissions(
  g: Pick<AgentGrant, "scopes">,
): { canEditFields: boolean; canUploadAttachments: boolean } {
  if (!Array.isArray(g.scopes)) return { canEditFields: true, canUploadAttachments: true };
  return {
    canEditFields: g.scopes.includes("case.write"),
    canUploadAttachments: g.scopes.includes("attachment.write"),
  };
}
