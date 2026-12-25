import { createElement, useState, type ReactElement } from "react";
import type {
  AuthProviderDescriptor,
  ConfirmationChallenge,
  Delegation,
  Locale,
  SanitizedOutboundContributionPreview,
} from "../../../../packages/adapters/identity/src/index.ts";
import type { WebRouteMounts } from "../lib/routes.ts";
import {
  buildAuthPageViewModel,
  buildConfirmationSummaryViewModel,
  buildGrantsPageViewModel,
  buildOutboundContributionViewModel,
  getIdentityConsoleCopy,
  type OrganizationSummary,
} from "./identity-console.ts";
import { buildOidcLoginUrl } from "./session-client.ts";

export interface AuthPageProps {
  subPath: string;
  locale?: Locale;
  providers?: readonly AuthProviderDescriptor[];
  appEnv?: string;
  hostname?: string;
  returnTo?: string;
  onSelectProvider?: (provider: AuthProviderDescriptor) => void;
}

const DEFAULT_PROVIDERS: readonly AuthProviderDescriptor[] = [
  {
    id: "oidc",
    method: "oidc",
    displayName: "OpenID Connect (OIDC)",
    implementationKind: "real_protocol",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: true,
    notes: "Organization OIDC sign-in with PKCE S256.",
  },
  {
    id: "enterprise-sso",
    method: "enterprise_sso",
    displayName: "Enterprise SSO",
    implementationKind: "real_protocol",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: true,
    notes: "Organization-configured OIDC federation.",
  },
  {
    id: "passkey-webauthn",
    method: "passkey_webauthn",
    displayName: "Passkey / WebAuthn",
    implementationKind: "real_protocol",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: true,
    notes: "Hardware or platform passkey challenge verification.",
  },
];

/**
 * Mountable G02 AuthPage component (compatible with WebRouteMounts["AuthPage"]).
 * Strictly hides local-dev identity providers outside local loopback environments.
 */
export function AuthPage(props: AuthPageProps): ReactElement {
  const locale = props.locale ?? "zh-CN";
  const vm = buildAuthPageViewModel({
    subPath: props.subPath,
    locale,
    providers: props.providers ?? DEFAULT_PROVIDERS,
    appEnv: props.appEnv,
    hostname:
      props.hostname ??
      (typeof window !== "undefined" ? window.location.hostname : undefined),
  });
  const loginHref = buildOidcLoginUrl(props.returnTo ?? "/");

  return createElement(
    "section",
    {
      className: "a2a-card a2a-identity-auth",
      "data-testid": "g02-auth-page",
      "data-subpath": vm.subPath,
      lang: vm.locale,
    },
    createElement("h1", null, vm.copy.authTitle),
    createElement("p", { className: "a2a-muted" }, vm.copy.authSubtitle),
    createElement(
      "p",
      { className: "a2a-notice", role: "note", "data-testid": "no-cloud-account-note" },
      vm.copy.noCloudAccountNote,
    ),
    vm.localDevAllowed
      ? createElement(
          "p",
          { className: "a2a-warning", role: "alert", "data-testid": "local-dev-warning" },
          vm.copy.localDevWarning,
        )
      : null,
    createElement(
      "ul",
      { className: "a2a-provider-list", "data-testid": "auth-provider-list" },
      ...vm.visibleProviders.map((provider) =>
        createElement(
          "li",
          {
            key: provider.id,
            className: "a2a-provider-item",
            "data-provider-id": provider.id,
            "data-impl-kind": provider.implementationKind,
          },
          createElement(
            "div",
            { className: "a2a-provider-header" },
            createElement("strong", null, provider.displayName),
            createElement(
              "span",
              { className: "a2a-badge" },
              provider.implementationKind === "real_protocol"
                ? vm.copy.realProtocolBadge
                : vm.copy.testDoubleBadge,
            ),
          ),
          createElement("p", { className: "a2a-small" }, provider.notes),
          provider.method === "oidc" && !props.onSelectProvider
            ? createElement(
                "a",
                { className: "a2a-btn a2a-btn-primary", href: loginHref },
                vm.copy.signInAction,
              )
            : createElement(
                "button",
                {
                  type: "button",
                  className: "a2a-btn a2a-btn-primary",
                  onClick: () => props.onSelectProvider?.(provider),
                },
                vm.copy.signInAction,
              ),
        ),
      ),
    ),
  );
}

export interface OrganizationSwitcherPanelProps {
  locale?: Locale;
  organizations: readonly OrganizationSummary[];
  onSwitch?: (targetTenantId: string) => void;
}

export function OrganizationSwitcherPanel(props: OrganizationSwitcherPanelProps): ReactElement {
  const locale = props.locale ?? "zh-CN";
  const copy = getIdentityConsoleCopy(locale);

  return createElement(
    "section",
    { className: "a2a-card a2a-org-switcher", "data-testid": "g02-org-switcher", lang: locale },
    createElement("h2", null, copy.orgSwitcherTitle),
    createElement("p", { className: "a2a-muted", role: "note" }, copy.orgSwitchWarning),
    createElement(
      "ul",
      { className: "a2a-org-list" },
      ...props.organizations.map((org) =>
        createElement(
          "li",
          { key: org.tenantId, "data-tenant-id": org.tenantId },
          createElement("strong", null, org.displayName),
          createElement("span", { className: "a2a-small" }, ` (${org.roles.join(", ")}) `),
          org.active
            ? createElement("span", { className: "a2a-badge", "aria-current": "true" }, copy.activeBadge)
            : createElement(
                "button",
                {
                  type: "button",
                  className: "a2a-btn",
                  onClick: () => props.onSwitch?.(org.tenantId),
                },
                copy.switchOrgAction,
              ),
        ),
      ),
    ),
  );
}

export interface GrantsPageProps {
  locale?: Locale;
  delegations?: readonly Delegation[];
  organizations?: readonly OrganizationSummary[];
  nowMs?: number;
  onRevoke?: (grantId: string) => void;
  onSwitchOrganization?: (targetTenantId: string) => void;
}

/**
 * Mountable G02 GrantsPage component (compatible with WebRouteMounts["GrantsPage"]).
 * Renders least-privilege AI delegations with immediate revocation and explicit non-submission guarantees.
 */
export function GrantsPage(props: GrantsPageProps): ReactElement {
  const locale = props.locale ?? "zh-CN";
  const vm = buildGrantsPageViewModel({
    locale,
    delegations: props.delegations ?? [],
    nowMs: props.nowMs,
  });

  return createElement(
    "section",
    { className: "a2a-card a2a-identity-grants", "data-testid": "g02-grants-page", lang: vm.locale },
    createElement("h1", null, vm.copy.grantsTitle),
    createElement("p", { className: "a2a-muted" }, vm.copy.grantsSubtitle),
    createElement(
      "p",
      { className: "a2a-warning", role: "note", "data-testid": "ai-never-submit-warning" },
      vm.copy.aiNeverSubmitWarning,
    ),
    props.organizations && props.organizations.length > 0
      ? createElement(OrganizationSwitcherPanel, {
          locale,
          organizations: props.organizations,
          onSwitch: props.onSwitchOrganization,
        })
      : null,
    vm.items.length === 0
      ? createElement("p", { "data-testid": "no-grants-empty" }, vm.copy.noGrantsText)
      : createElement(
          "ul",
          { className: "a2a-grants-list", "data-testid": "delegation-list" },
          ...vm.items.map((item) =>
            createElement(
              "li",
              { key: item.grantId, "data-grant-id": item.grantId, "data-status": item.status },
              createElement(
                "div",
                null,
                createElement("strong", null, item.agent),
                createElement("span", null, ` · ${item.resource} `),
                createElement(
                  "span",
                  { className: "a2a-badge" },
                  item.status === "ACTIVE"
                    ? vm.copy.activeGrantBadge
                    : item.status === "REVOKED"
                      ? vm.copy.revokedBadge
                      : vm.copy.expiredBadge,
                ),
              ),
              createElement(
                "dl",
                null,
                createElement("dt", null, vm.copy.allowedActionsLabel),
                createElement("dd", null, item.allowedActions.join(", ")),
                createElement("dt", null, vm.copy.allowedFieldsLabel),
                createElement("dd", null, item.allowedFields.join(", ") || "—"),
                createElement("dt", null, vm.copy.expiresAtLabel),
                createElement("dd", null, item.expiresAt),
              ),
              item.canRevoke
                ? createElement(
                    "button",
                    {
                      type: "button",
                      className: "a2a-btn a2a-btn-danger",
                      "data-testid": `revoke-${item.grantId}`,
                      onClick: () => props.onRevoke?.(item.grantId),
                    },
                    vm.copy.revokeAction,
                  )
                : null,
            ),
          ),
        ),
  );
}

export interface ConfirmationSummaryCardProps {
  locale?: Locale;
  challenge: ConfirmationChallenge;
  initialAcknowledged?: boolean;
  nowMs?: number;
  onConfirm?: (challengeId: string) => void;
}

/**
 * Trusted user confirmation summary component displaying every cryptographically bound detail:
 * recipient, form name, template version, application version, field summary, attachments summary,
 * data purpose, important declarations, and payload digest.
 */
export function ConfirmationSummaryCard(props: ConfirmationSummaryCardProps): ReactElement {
  const locale = props.locale ?? "zh-CN";
  const [acknowledged, setAcknowledged] = useState(props.initialAcknowledged ?? false);
  const vm = buildConfirmationSummaryViewModel({
    locale,
    challenge: props.challenge,
    acknowledgedDeclarations: acknowledged,
    nowMs: props.nowMs,
  });
  const c = vm.challenge;

  return createElement(
    "section",
    {
      className: "a2a-card a2a-confirmation-summary",
      "data-testid": "g02-confirmation-summary",
      "data-challenge-id": c.challengeId,
      "data-status": c.status,
      lang: vm.locale,
    },
    createElement("h1", null, vm.copy.confirmTitle),
    createElement("p", { className: "a2a-muted" }, vm.copy.confirmSubtitle),
    vm.isInvalidated
      ? createElement(
          "p",
          { className: "a2a-error", role: "alert", "data-testid": "confirmation-invalidated-alert" },
          vm.copy.confirmInvalidatedWarning,
        )
      : null,
    vm.isExpired
      ? createElement(
          "p",
          { className: "a2a-error", role: "alert", "data-testid": "confirmation-expired-alert" },
          vm.copy.confirmExpiredWarning,
        )
      : null,
    createElement(
      "dl",
      { className: "a2a-confirm-meta" },
      createElement("dt", null, vm.copy.recipientLabel),
      createElement("dd", null, c.recipientOrganization),
      createElement("dt", null, vm.copy.formNameLabel),
      createElement("dd", null, c.formName),
      createElement("dt", null, vm.copy.templateVersionLabel),
      createElement("dd", null, `${c.templateId}@${c.templateVersion}`),
      createElement("dt", null, vm.copy.applicationVersionLabel),
      createElement("dd", null, `${c.applicationId} (v${c.applicationVersion})`),
      createElement("dt", null, vm.copy.dataPurposeLabel),
      createElement("dd", null, c.dataPurpose),
      createElement("dt", null, vm.copy.expiresAtLabel),
      createElement("dd", null, c.expiresAt),
      createElement("dt", null, vm.copy.digestLabel),
      createElement("dd", null, createElement("code", null, c.payloadDigest)),
    ),
    createElement("h2", null, vm.copy.fieldsSummaryLabel),
    createElement(
      "ul",
      { "data-testid": "confirmation-fields-summary" },
      ...c.fieldsSummary.map((f) =>
        createElement(
          "li",
          { key: f.key, "data-sensitivity": f.sensitivity },
          `${f.label}: ${f.displayValue}`,
        ),
      ),
    ),
    createElement("h2", null, vm.copy.attachmentsSummaryLabel),
    createElement(
      "ul",
      { "data-testid": "confirmation-attachments-summary" },
      ...c.attachmentsSummary.map((att) =>
        createElement(
          "li",
          { key: `${att.key}:${att.attachmentId}` },
          `${att.fileName} (${att.mediaType}, ${att.sizeBytes} B, sha256:${att.sha256.slice(0, 12)})`,
        ),
      ),
    ),
    createElement("h2", null, vm.copy.declarationsLabel),
    createElement(
      "ul",
      { "data-testid": "confirmation-declarations" },
      ...c.importantDeclarations.map((decl, idx) => createElement("li", { key: String(idx) }, decl)),
    ),
    createElement(
      "label",
      { className: "a2a-checkbox" },
      createElement("input", {
        type: "checkbox",
        checked: acknowledged,
        disabled: vm.isExpired || vm.isInvalidated,
        onChange: (e: { target: { checked: boolean } }) => setAcknowledged(e.target.checked),
      }),
      " ",
      vm.copy.confirmSubmitAction,
    ),
    createElement(
      "div",
      { className: "a2a-row" },
      createElement(
        "button",
        {
          type: "button",
          className: "a2a-btn a2a-btn-primary",
          disabled: !vm.canConfirm,
          "data-testid": "confirmation-submit-btn",
          onClick: () => {
            if (vm.canConfirm) props.onConfirm?.(c.challengeId);
          },
        },
        vm.copy.confirmSubmitAction,
      ),
    ),
  );
}

export interface OutboundContributionConsentCardProps {
  locale?: Locale;
  preview: SanitizedOutboundContributionPreview;
  onCancel?: () => void;
  onConfirm?: (previewDigest: string) => void;
}

/**
 * Self-hosted outbound contribution preview & explicit consent card (EX-08).
 * Shows every public field to be uploaded and all private keys stripped locally; cancel sends 0 requests.
 */
export function OutboundContributionConsentCard(
  props: OutboundContributionConsentCardProps,
): ReactElement {
  const locale = props.locale ?? "zh-CN";
  const vm = buildOutboundContributionViewModel({ locale, preview: props.preview });
  const p = vm.preview;

  return createElement(
    "section",
    {
      className: "a2a-card a2a-outbound-preview",
      "data-testid": "g02-outbound-contribution-preview",
      "data-preview-digest": p.previewDigest,
      lang: vm.locale,
    },
    createElement("h1", null, vm.copy.outboundTitle),
    createElement("p", { className: "a2a-muted" }, vm.copy.outboundSubtitle),
    createElement("p", { className: "a2a-notice", role: "note" }, vm.copy.noLocalCredentialsNote),
    createElement(
      "dl",
      null,
      createElement("dt", null, vm.copy.targetServiceLabel),
      createElement("dd", null, p.targetServiceOrigin),
      createElement("dt", null, "Title"),
      createElement("dd", null, p.publicFields.title),
      createElement("dt", null, "License"),
      createElement("dd", null, `${p.publicFields.license.spdxId ?? "Custom"} (${p.publicFields.license.reusePolicy})`),
      createElement("dt", null, vm.copy.strippedKeysLabel),
      createElement(
        "dd",
        { "data-testid": "stripped-private-keys" },
        p.strippedPrivateKeys.join(", ") || "—",
      ),
    ),
    createElement(
      "div",
      { className: "a2a-row" },
      createElement(
        "button",
        {
          type: "button",
          className: "a2a-btn",
          "data-testid": "outbound-cancel-btn",
          onClick: () => props.onCancel?.(),
        },
        vm.copy.cancelAction,
      ),
      createElement(
        "button",
        {
          type: "button",
          className: "a2a-btn a2a-btn-primary",
          "data-testid": "outbound-confirm-btn",
          onClick: () => props.onConfirm?.(p.previewDigest),
        },
        vm.copy.confirmOutboundAction,
      ),
    ),
  );
}

/**
 * Ready-to-wire mount table for G00-B AppRouter (`WebRouteMounts`).
 */
export const G02IdentityMounts: Partial<WebRouteMounts> = {
  AuthPage,
  GrantsPage,
};
