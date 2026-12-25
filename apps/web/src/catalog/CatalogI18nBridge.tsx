import React, { useCallback, useMemo } from "react";
import type { Locale } from "@a2aform/contracts";
import {
  I18nContext,
  I18nProvider as LocalI18nProvider,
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
import { useOptionalLibI18n } from "../lib/i18n";

/**
 * Unifies apps/web/src/lib/i18n (AppRouter root) and apps/web/src/i18n (Catalog & ApplicantApp)
 * into a single synchronized locale state across all routes, while supporting standalone unit tests.
 */
export function CatalogI18nBridge({
  initialLocale = "zh-CN",
  children,
}: {
  initialLocale?: SupportedLocale;
  children: React.ReactNode;
}): React.ReactElement {
  const existing = useOptionalI18n();
  const lib = useOptionalLibI18n();

  const locale: SupportedLocale = normalizeLocale(lib?.locale ?? initialLocale);

  const setLocale = useCallback(
    (next: string) => {
      lib?.setLocale(normalizeLocale(next) as Locale);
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

  const adaptedValue = useMemo<I18nContextValue>(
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

  if (existing) {
    return <>{children}</>;
  }
  if (lib) {
    return <I18nContext.Provider value={adaptedValue}>{children}</I18nContext.Provider>;
  }
  return <LocalI18nProvider initialLocale={initialLocale}>{children}</LocalI18nProvider>;
}
