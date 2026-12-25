import React, { useCallback, useMemo } from "react";
import type { Locale } from "@a2aform/contracts";
import {
  I18nContext,
  LOCALE_NATIVE_NAMES,
  SUPPORTED_LOCALES,
  formatLocaleBytes,
  formatLocaleDateTime,
  formatMessage,
  normalizeLocale,
  useOptionalI18n,
  type I18nContextValue,
  type SupportedLocale,
  type TranslationParams,
} from "../i18n";
import { useI18n as useLibI18n } from "../lib/i18n";

/**
 * Adapts apps/web/src/lib/i18n (mounted by main.tsx / AppRouter) into apps/web/src/i18n's
 * I18nContext so shared UI components (Modal, Badge, StatusBadge, ContributionStatusBadge)
 * and all G04 Catalog pages react live to AppRouter language switches WITHOUT unmounting
 * or discarding filters, search queries, form inputs, or simulation state!
 */
function LibToLocalI18nAdapter({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const lib = useLibI18n();
  const locale: SupportedLocale = normalizeLocale(lib.locale);

  const setLocale = useCallback(
    (next: string) => {
      lib.setLocale(normalizeLocale(next) as Locale);
    },
    [lib],
  );

  const t = useCallback(
    (key: string, params?: TranslationParams, fallbackText?: string) =>
      formatMessage(locale, key, params, fallbackText),
    [locale],
  );

  const formatDateTime = useCallback(
    (iso: string) => formatLocaleDateTime(locale, iso),
    [locale],
  );

  const formatBytes = useCallback(
    (bytes: number) => formatLocaleBytes(locale, bytes),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t,
      formatDateTime,
      formatBytes,
      supportedLocales: SUPPORTED_LOCALES,
      nativeNames: LOCALE_NATIVE_NAMES,
    }),
    [locale, setLocale, t, formatDateTime, formatBytes],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/**
 * Ensures any G04 page works seamlessly whether rendered:
 * 1) Inside AppRouter (wrapped in apps/web/src/lib/i18n's I18nProvider), OR
 * 2) Standalone in unit/component tests (wrapped in apps/web/src/i18n's I18nProvider).
 */
export function CatalogI18nBridge({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const existing = useOptionalI18n();
  if (existing) {
    return <>{children}</>;
  }
  return <LibToLocalI18nAdapter>{children}</LibToLocalI18nAdapter>;
}
