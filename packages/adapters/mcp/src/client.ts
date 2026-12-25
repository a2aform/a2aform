// Standalone MCP Streamable HTTP client (docs/engineering/clients.md "自有 MCP 测试端").
// Speaks real HTTP JSON-RPC 2.0 against /mcp for integration tests and local CLI verification.

export interface McpClientOptions {
  endpointUrl: string;
  accessToken?: string;
  tenantOriginHeader?: string;
  locale?: "zh-CN" | "en" | "ja" | "es";
  profile?: "core-v0.1" | "extended";
}

export interface McpToolCallResponse<T = Record<string, unknown>> {
  isError: boolean;
  structuredContent: T;
  content: { type: string; text: string }[];
}

export class McpStreamableHttpClient {
  private readonly endpointUrl: string;
  private accessToken?: string;
  private readonly tenantOriginHeader?: string;
  private readonly locale: string;
  private readonly profile?: "core-v0.1" | "extended";
  private seq = 1;

  constructor(options: McpClientOptions) {
    this.endpointUrl = options.endpointUrl;
    this.accessToken = options.accessToken;
    this.tenantOriginHeader = options.tenantOriginHeader;
    this.locale = options.locale ?? "zh-CN";
    this.profile = options.profile;
  }

  setAccessToken(token: string | undefined): void {
    this.accessToken = token;
  }

  private async rpc<T>(method: string, params?: Record<string, unknown>): Promise<{ status: number; body: T; headers: Headers }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Accept-Language": this.locale,
    };
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }
    if (this.tenantOriginHeader) {
      headers["x-a2aform-origin"] = this.tenantOriginHeader;
    }
    if (this.profile) {
      headers["x-a2aform-mcp-profile"] = this.profile;
    }

    const res = await fetch(this.endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.seq++,
        method,
        ...(params ? { params } : {}),
      }),
    });

    const body = (await res.json()) as T;
    return { status: res.status, body, headers: res.headers };
  }

  async initialize(protocolVersion = "2025-06-18") {
    const res = await this.rpc<{ result?: Record<string, unknown>; error?: Record<string, unknown> }>("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "a2aform-mcp-test-client", version: "0.2.0" },
    });
    return res;
  }

  async listTools(params?: Record<string, unknown>) {
    const res = await this.rpc<{
      result?: {
        tools: {
          name: string;
          description: string;
          inputSchema?: Record<string, unknown>;
          outputSchema?: Record<string, unknown>;
          annotations?: Record<string, boolean>;
          _meta?: Record<string, unknown>;
        }[];
      };
      error?: Record<string, unknown>;
    }>("tools/list", params);
    return res;
  }

  async callTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown>) {
    const res = await this.rpc<{ result?: McpToolCallResponse<T>; error?: { code: number; message: string; data?: Record<string, unknown> } }>("tools/call", {
      name,
      arguments: args,
    });
    return res;
  }
}
