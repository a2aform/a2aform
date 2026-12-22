import type { AttachmentLookup, AttachmentMetadata, FormDefinition } from "../types.ts";

/**
 * Relocation allowance form definition v3, matching fixtures/manifest.*.json.
 */
export const RELOCATION_FORM_V3: FormDefinition = {
  slug: "relocation",
  formVersion: 3,
  auth: "organization",
  allowManualReview: true,
  manualReviewFieldKey: "signedProof",
  fields: [
    { key: "renterName", type: "text", required: true, webOnly: false },
    { key: "address", type: "text", required: true, webOnly: false },
    { key: "leaseStart", type: "date", required: true, webOnly: false },
    { key: "leaseEnd", type: "date", required: true, webOnly: false },
    { key: "leaseNo", type: "text", required: true, webOnly: false },
    {
      key: "leasePages",
      type: "attachment",
      required: true,
      webOnly: false,
      maxBytes: 10_485_760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
    {
      key: "signedProof",
      type: "attachment",
      required: true,
      webOnly: false,
      maxBytes: 10_485_760,
      acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
    },
  ],
  rules: [
    {
      op: "dateOrder",
      keys: ["leaseStart", "leaseEnd"],
      code: "INVALID_RANGE",
    },
    {
      op: "allowedEvidence",
      keys: ["signedProof"],
      accepts: ["signedPage", "electronicCompletion"],
      code: "EVIDENCE_NOT_ACCEPTED",
    },
    {
      op: "matchingDocumentNumber",
      keys: ["leaseNo", "leasePages", "signedProof"],
      code: "LEASE_NO_MISMATCH",
    },
    {
      op: "allPartiesSigned",
      keys: ["signedProof"],
      code: "SIGNATURES_INCOMPLETE",
    },
  ],
};

/**
 * Synthetic attachment catalog matching reference/flow.py FILES for tests and replay.
 */
export const REFERENCE_ATTACHMENTS: readonly AttachmentMetadata[] = [
  {
    attachmentId: "at_11",
    fieldKey: "leasePages",
    fileName: "lease-ZL-2846.pdf",
    documentNumber: "ZL-2846",
    allPartiesSigned: null,
    scanStatus: "CLEAN",
  },
  {
    attachmentId: "at_12",
    fieldKey: "signedProof",
    fileName: "proof-ZL-2846.pdf",
    documentNumber: "ZL-2846",
    allPartiesSigned: true,
    evidenceType: "electronicCompletion",
    scanStatus: "CLEAN",
  },
  {
    attachmentId: "at_13",
    fieldKey: "signedProof",
    fileName: "proof-ZL-2846-clear.pdf",
    documentNumber: "ZL-2846",
    allPartiesSigned: true,
    evidenceType: "signedPage",
    scanStatus: "CLEAN",
  },
  {
    attachmentId: "at_old",
    fieldKey: "signedProof",
    fileName: "proof-ZL-1730.pdf",
    documentNumber: "ZL-1730",
    allPartiesSigned: true,
    evidenceType: "electronicCompletion",
    scanStatus: "CLEAN",
  },
  {
    attachmentId: "at_partial",
    fieldKey: "signedProof",
    fileName: "proof-ZL-2846-partial.pdf",
    documentNumber: "ZL-2846",
    allPartiesSigned: false,
    evidenceType: "electronicCompletion",
    scanStatus: "CLEAN",
  },
  {
    attachmentId: "at_blurry",
    fieldKey: "signedProof",
    fileName: "proof-ZL-2846-blurry.pdf",
    documentNumber: "ZL-2846",
    allPartiesSigned: null,
    evidenceType: "signedPage",
    scanStatus: "CLEAN",
  },
];

export function createLookupFromList(
  items: readonly AttachmentMetadata[],
): AttachmentLookup {
  const index = new Map<string, AttachmentMetadata>();
  for (const item of items) {
    index.set(`${item.fieldKey}::${item.attachmentId}`, item);
  }
  return (fieldKey, attachmentId) => index.get(`${fieldKey}::${attachmentId}`);
}

export const lookupReferenceAttachment: AttachmentLookup = createLookupFromList(
  REFERENCE_ATTACHMENTS,
);
