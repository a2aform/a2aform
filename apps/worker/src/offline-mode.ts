import type { WorkerEnv } from "@a2aform/contracts";

/**
 * Explicit deployment switches for offline / self-hosted intranet operation (AF-032).
 *
 * - APP_ENV=selfhosted marks a self-hosted deployment. Unlike APP_ENV=local it never enables
 *   local test endpoints (/local/test/*), the password-less /auth/local-login, simulated DNS
 *   or the mail stub.
 * - DEPLOYMENT_MODE=offline additionally allows plain HTTP on non-loopback intranet hosts.
 * - LOCAL_ACCOUNTS=true enables username/password sign-in against the local_accounts table.
 *
 * Both optional switches are honoured only when APP_ENV is exactly "selfhosted", so a hosted
 * staging or production deployment (APP_ENV=staging|production) keeps its HTTPS redirect and
 * OIDC login even if one of these variables is set by mistake.
 */
export interface OfflineEnv extends WorkerEnv {
  DEPLOYMENT_MODE?: string;
  LOCAL_ACCOUNTS?: string;
}

export function isSelfHosted(env: WorkerEnv): boolean {
  return env.APP_ENV === "selfhosted";
}

/** Plain HTTP allowed on intranet hosts: APP_ENV=selfhosted and DEPLOYMENT_MODE=offline. */
export function offlineHttpAllowed(env: WorkerEnv): boolean {
  return isSelfHosted(env) && (env as OfflineEnv).DEPLOYMENT_MODE === "offline";
}

/** Local password accounts: APP_ENV=selfhosted and LOCAL_ACCOUNTS=true. */
export function localAccountsEnabled(env: WorkerEnv): boolean {
  return isSelfHosted(env) && (env as OfflineEnv).LOCAL_ACCOUNTS === "true";
}
