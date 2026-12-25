// Builds /.well-known/agent-card.json for A2A v1.0.1.
// Exposes ONLY generic skills form.prepare and form.status — never enumerates private forms or form slugs.
// Declares custom A2A Form capabilities strictly inside standard A2A v1.0.1 capabilities.extensions.
import {
  A2A_FORM_EXTENSION_NAMESPACE,
  A2A_FORM_EXTENSION_URI,
  A2A_FORM_EXTENSION_VERSION,
  DISCOVERY_RESOURCE_TYPES,
  type VerifiedTenantOrigin,
} from "../../../../apps/worker/src/agents/contracts.ts";
import type { AgentCard } from "./types.ts";

export function buildAgentCard(tenant: VerifiedTenantOrigin): AgentCard {
  const cardName = /^a2a\s*form\b/i.test(tenant.displayName.trim())
    ? `${tenant.displayName.trim()} Agent`
    : `${tenant.displayName.trim()} A2A Form Agent`;
  return {
    protocolVersion: "1.0.1",
    name: cardName,
    description:
      "Prepare and track authorized form applications via A2A Form v0.1. Final submission always requires applicant confirmation in the browser.",
    url: `${tenant.origin}/a2a`,
    version: "0.2.0",
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
      extensions: [
        {
          uri: A2A_FORM_EXTENSION_URI,
          description:
            "A2A Form custom protocol extension (namespace: a2a-form, version: 1.0): multi-resource discovery, isolated practice simulations, repeated-group single-item correction, and strict browser-only confirmation.",
          required: false,
          params: {
            namespace: A2A_FORM_EXTENSION_NAMESPACE,
            version: A2A_FORM_EXTENSION_VERSION,
            profile: "a2a-form/0.1",
            resourceTypes: [...DISCOVERY_RESOURCE_TYPES],
            simulationIsolated: true,
            browserConfirmationRequired: true,
            autoSubmitForbidden: true,
            autoContributionForbidden: true,
          },
        },
      ],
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
          "Assist an authorized applicant with discovering form requirements, isolated practice simulation, filling non-webOnly fields, uploading user-selected attachments, running precheck, single-item corrections, and requesting browser confirmation.",
        tags: ["a2a-form", "prepare", "correction", "simulation"],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
      {
        id: "form.status",
        name: "Check Application Status",
        description:
          "Discover link capabilities, read authorized case status, active correction requests, and submitted receipt references without modifying state.",
        tags: ["a2a-form", "status", "read-only", "discovery"],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
    ],
  };
}
