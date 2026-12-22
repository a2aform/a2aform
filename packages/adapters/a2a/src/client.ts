// Independent A2A v1.0.1 JSON-RPC HTTP client for end-to-end verification.
import { randomUUID } from "node:crypto";
import type { A2AFormPayload, A2ATask, AgentCard } from "./types.ts";

export interface A2AClientOptions {
  baseUrl: string;
  accessToken?: string;
  tenantOriginHeader?: string;
  locale?: "zh-CN" | "en" | "ja" | "es";
}

export class A2AClient {
  private readonly baseUrl: string;
  private accessToken?: string;
  private readonly tenantOriginHeader?: string;
  private readonly locale: string;
  private seq = 1;

  constructor(options: A2AClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.accessToken = options.accessToken;
    this.tenantOriginHeader = options.tenantOriginHeader;
    this.locale = options.locale ?? "zh-CN";
  }

  setAccessToken(token: string | undefined): void {
    this.accessToken = token;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Accept-Language": this.locale,
    };
    if (this.accessToken) h.Authorization = `Bearer ${this.accessToken}`;
    if (this.tenantOriginHeader) h["x-a2aform-origin"] = this.tenantOriginHeader;
    return h;
  }

  async fetchAgentCard(): Promise<{ status: number; card?: AgentCard; raw: unknown }> {
    const res = await fetch(`${this.baseUrl}/.well-known/agent-card.json`, {
      method: "GET",
      headers: this.headers(),
    });
    const raw = await res.json();
    return { status: res.status, card: res.ok ? (raw as AgentCard) : undefined, raw };
  }

  private async rpc<T>(method: string, params: Record<string, unknown>): Promise<{ status: number; body: T }> {
    const res = await fetch(`${this.baseUrl}/a2a`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.seq++,
        method,
        params,
      }),
    });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  async sendMessage(params: {
    payload: A2AFormPayload | Record<string, unknown>;
    contextId?: string;
    taskId?: string;
  }) {
    return this.rpc<{ result?: { task: A2ATask }; error?: { code: number; message: string; data?: Record<string, unknown> } }>(
      "message/send",
      {
        message: {
          messageId: `msg_${randomUUID().slice(0, 8)}`,
          role: "user",
          ...(params.contextId ? { contextId: params.contextId } : {}),
          ...(params.taskId ? { taskId: params.taskId } : {}),
          parts: [{ kind: "data", data: params.payload }],
        },
      },
    );
  }

  async getTask(taskId: string) {
    return this.rpc<{ result?: { task: A2ATask }; error?: { code: number; message: string; data?: Record<string, unknown> } }>(
      "tasks/get",
      { id: taskId },
    );
  }

  async cancelTask(taskId: string) {
    return this.rpc<{ result?: { task: A2ATask }; error?: { code: number; message: string; data?: Record<string, unknown> } }>(
      "tasks/cancel",
      { id: taskId },
    );
  }
}
