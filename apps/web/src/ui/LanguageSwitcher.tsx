import { formatMessage, LOCALE_NATIVE_NAMES, SUPPORTED_LOCALES, useOptionalI18n, type SupportedLocale } from "../i18n";
import { ChoiceGroup } from "./ChoiceGroup";
import type { LanguageSwitcherProps } from "./types";

const shortNames = { "zh-CN": "中", en: "EN", ja: "日", es: "ES" };
const languages = SUPPORTED_LOCALES.map((code) => ({
  value: code, label: shortNames[code], fullLabel: LOCALE_NATIVE_NAMES[code], lang: code,
}));

export function LanguageSwitcher({ locale, onChange }: LanguageSwitcherProps) {
  const context = useOptionalI18n();
  const current = locale ?? context?.locale ?? "zh-CN";
  return (
    <ChoiceGroup
      data-testid="language-switcher"
      variant="language"
      label={formatMessage(current, "nav.language")}
      options={languages}
      value={current}
      onChange={(next) => {
        context?.setLocale(next);
        onChange?.(next as SupportedLocale);
      }}
    />
  );
}
