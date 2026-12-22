import type { FormRole, OAuthScope } from "../../../../packages/adapters/identity/src/index.ts";
import type { FetchLike } from "./manifest-guard.ts";

export interface CurrentPrincipalResponse {
  authenticated: boolean;
  principal: {
    principalId: string;
    kind: "USER" | "ANONYMOUS" | "SYSTEM";
    isTrustedWebSession: boolean;
    roles: FormRole[];
  } | null;
  csrfToken?: string;
}

export interface AgentGrantSummary {
  grantId: string;
  clientId: string;
  formId: string;
  formSlug: string;
  scopes: OAuthScope[];
  expiresAt: string;
  revokedAt: string | null;
}

export function buildOidcLoginUrl(returnTo: string): string {
  const safePath = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  return `/auth/login?returnTo=${encodeURIComponent(safePath)}`;
}

export class WebIdentityClient {
  private readonly baseUrl: string;
  private readonly fetcher: FetchLike;
  private csrfToken: string | null = null;

  constructor(options: { baseUrl?: string; fetcher?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? "";
    this.fetcher = options.fetcher ?? fetch;
  }

  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  async fetchMe(): Promise<CurrentPrincipalResponse> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/me`, {
      method: "GET",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    const data = (await res.json()) as CurrentPrincipalResponse;
    this.csrfToken = data.csrfToken ?? null;
    return data;
  }

  async startAnonymousSession(formSlug: string): Promise<{
    principalId: string;
    kind: "ANONYMOUS";
    formSlug: string;
    csrfToken: string;
  }> {
    const res = await this.fetcher(`${this.baseUrl}/auth/anonymous`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ formSlug }),
    });
    if (!res.ok) {
      throw new Error(`Anonymous session failed: ${res.status}`);
    }
    const data = (await res.json()) as {
      principalId: string;
      kind: "ANONYMOUS";
      formSlug: string;
      csrfToken: string;
    };
    this.csrfToken = data.csrfToken;
    return data;
  }

  async logout(): Promise<void> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    const res = await this.fetcher(`${this.baseUrl}/auth/logout`, {
      method: "POST",
      credentials: "same-origin",
      headers,
    });
    if (!res.ok) {
      throw new Error(`Logout failed: ${res.status}`);
    }
    this.csrfToken = null;
  }

  async listMyGrants(): Promise<AgentGrantSummary[]> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/me/grants`, {
      method: "GET",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`Failed to list grants: ${res.status}`);
    }
    const data = (await res.json()) as { items: AgentGrantSummary[] };
    return data.items;
  }

  async revokeGrant(grantId: string): Promise<{ grantId: string; revokedAt: string }> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    const res = await this.fetcher(
      `${this.baseUrl}/api/v1/me/grants/${encodeURIComponent(grantId)}/revoke`,
      {
        method: "POST",
        credentials: "same-origin",
        headers,
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to revoke grant: ${res.status}`);
    }
    return (await res.json()) as { grantId: string; revokedAt: string };
  }
}
