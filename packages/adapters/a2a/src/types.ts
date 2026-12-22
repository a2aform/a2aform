// A2A v1.0.1 protocol types for A2A Form (contracts/agent-integration.md).
import type { FieldValue, Locale } from "../../../../apps/worker/src/agents/contracts.ts";

export type A2ATaskState =
  | "TASK_STATE_SUBMITTED"
  | "TASK_STATE_WORKING"
  | "TASK_STATE_INPUT_REQUIRED"
  | "TASK_STATE_AUTH_REQUIRED"
  | "TASK_STATE_COMPLETED"
  | "TASK_STATE_CANCELED"
  | "TASK_STATE_FAILED";

export const TERMINAL_TASK_STATES = new Set<A2ATaskState>([
  "TASK_STATE_COMPLETED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_FAILED",
]);

export interface AgentSkill {
  id: "form.prepare" | "form.status";
  name: string;
  description: string;
  tags: string[];
  inputModes: string[];
  outputModes: string[];
}

export interface AgentCard {
  protocolVersion: "1.0.1";
  name: string;
  description: string;
  url: string;
  version: string;
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    stateTransitionHistory: boolean;
  };
  securitySchemes: {
    oauth2: {
      type: "oauth2";
      flows: {
        authorizationCode: {
          authorizationUrl: string;
          tokenUrl: string;
          scopes: Record<string, string>;
        };
      };
    };
  };
  security: { oauth2: string[] }[];
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: AgentSkill[];
}

export type A2AFormAction =
  | "get_form"
  | "list_my_cases"
  | "get_case"
  | "create_case"
  | "patch_case"
  | "upload_attachment"
  | "precheck_case"
  | "request_confirmation"
  | "prepare_form";

export interface A2AFormPayload {
  profile: "a2a-form/0.1";
  action: A2AFormAction;
  formUrl?: string;
  caseId?: string;
  formVersion?: number;
  version?: number;
  precheckId?: string;
  locale?: Locale;
  fields?: Record<string, FieldValue>;
  attachment?: {
    key: string;
    fileName: string;
    mediaType: string;
    contentBase64: string;
  };
}

export interface A2ADataPart {
  kind: "data";
  data: Record<string, unknown>;
}

export interface A2ATextPart {
  kind: "text";
  text: string;
}

export type A2APart = A2ADataPart | A2ATextPart;

export interface A2AMessage {
  messageId: string;
  role: "user" | "agent";
  contextId?: string;
  taskId?: string;
  parts: A2APart[];
}

export interface A2ATaskStatus {
  state: A2ATaskState;
  timestamp: string;
  message?: A2AMessage;
}

export interface A2ATask {
  id: string;
  contextId: string;
  status: A2ATaskStatus;
  metadata?: Record<string, unknown>;
  artifacts?: {
    artifactId: string;
    name: string;
    parts: A2APart[];
  }[];
}
