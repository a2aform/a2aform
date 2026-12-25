import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  formatLocaleBytes,
  formatLocaleDateTime,
  formatMessage,
  normalizeLocale,
} from "./dictionaries";
import {
  DEFAULT_LOCALE,
  LOCALE_NATIVE_NAMES,
  SUPPORTED_LOCALES,
  type I18nContextValue,
  type SupportedLocale,
  type TranslationParams,
} from "./types";

export const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  initialLocale?: string;
  onLocaleChange?: (locale: SupportedLocale) => void;
  children: React.ReactNode;
}

export function I18nProvider({
  initialLocale,
  onLocaleChange,
  children,
}: I18nProviderProps): React.ReactElement {
  const [locale, setLocaleState] = useState<SupportedLocale>(() =>
    normalizeLocale(initialLocale ?? DEFAULT_LOCALE)
  );

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const setLocale = useCallback(
    (next: string) => {
      const normalized = normalizeLocale(next);
      setLocaleState(normalized);
      onLocaleChange?.(normalized);
    },
    [onLocaleChange]
  );

  const t = useCallback(
    (key: string, params?: TranslationParams, fallbackText?: string) =>
      formatMessage(locale, key, params, fallbackText),
    [locale]
  );

  const formatDateTime = useCallback(
    (iso: string) => formatLocaleDateTime(locale, iso),
    [locale]
  );

  const formatBytes = useCallback(
    (bytes: number) => formatLocaleBytes(locale, bytes),
    [locale]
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
    [locale, setLocale, t, formatDateTime, formatBytes]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useOptionalI18n(): I18nContextValue | null {
  return useContext(I18nContext);
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within an I18nProvider");
  }
  return ctx;
}
