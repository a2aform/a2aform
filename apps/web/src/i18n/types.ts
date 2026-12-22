export type SupportedLocale = "zh-CN" | "en" | "ja" | "es";

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  "zh-CN",
  "en",
  "ja",
  "es",
] as const;

export const DEFAULT_LOCALE: SupportedLocale = "zh-CN";

export const LOCALE_NATIVE_NAMES: Record<SupportedLocale, string> = {
  "zh-CN": "简体中文",
  en: "English",
  ja: "日本語",
  es: "Español",
};

export type LocaleDictionary = Record<string, string>;

export type TranslationParams = Record<string, string | number | undefined>;

export interface I18nContextValue {
  locale: SupportedLocale;
  setLocale: (next: string) => void;
  t: (key: string, params?: TranslationParams, fallbackText?: string) => string;
  formatDateTime: (iso: string) => string;
  formatBytes: (bytes: number) => string;
  supportedLocales: readonly SupportedLocale[];
  nativeNames: Record<SupportedLocale, string>;
}
