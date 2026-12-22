// Builds /.well-known/agent-card.json for A2A v1.0.1.
// Exposes ONLY generic skills form.prepare and form.status — never enumerates private forms.
import type { VerifiedTenantOrigin } from "../../../../apps/worker/src/agents/contracts.ts";
import type { AgentCard } from "./types.ts";

export function buildAgentCard(tenant: VerifiedTenantOrigin): AgentCard {
  return {
    protocolVersion: "1.0.1",
    name: `${tenant.displayName} A2A Form Agent`,
    description:
      "Prepare and track authorized form applications via A2A Form v0.1. Final submission always requires applicant confirmation in the browser.",
    url: `${tenant.origin}/a2a`,
    version: "0.1.0",
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    securitySchemes: {
      oauth2: {
        type: "oauth2",
        flows: {
          authorizationCode: {
            authorizationUrl: `${tenant.authorizationServer}/oauth/authorize`,
            tokenUrl: `${tenant.authorizationServer}/oauth/token`,
            scopes: {
              "form.read": "Read authorized form definitions",
              "case.read": "Read applicant's authorized cases and receipts",
              "case.write": "Create and update authorized drafts or corrections",
              "attachment.write": "Upload user-selected attachments for authorized fields",
              "case.check": "Run server-side precheck",
              "confirmation.request": "Request applicant browser confirmation (cannot approve)",
            },
          },
        },
      },
    },
    security: [
      {
        oauth2: ["form.read", "case.read"],
      },
    ],
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "form.prepare",
        name: "Prepare Form Application",
        description:
          "Assist an authorized applicant with discovering form requirements, filling non-webOnly fields, uploading user-selected attachments, running precheck, and requesting browser confirmation.",
        tags: ["a2a-form", "prepare", "correction"],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
      {
        id: "form.status",
        name: "Check Application Status",
        description:
          "Read authorized case status, active correction requests, and submitted receipt references without modifying state.",
        tags: ["a2a-form", "status", "read-only"],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
    ],
  };
}
