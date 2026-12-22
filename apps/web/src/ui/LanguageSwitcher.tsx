import React from "react";
import { useI18n, type SupportedLocale } from "../i18n";
import type { LanguageSwitcherProps } from "./types";

export function LanguageSwitcher({
  locale: controlledLocale,
  onChange,
}: LanguageSwitcherProps): React.ReactElement {
  const { locale, setLocale, supportedLocales, nativeNames, t } = useI18n();
  const active = controlledLocale ?? locale;

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as SupportedLocale;
    setLocale(next);
    onChange?.(next);
  };

  return (
    <label className="a2a-lang-switcher">
      <span className="a2a-small">{t("nav.language")}</span>
      <select
        className="a2a-lang-select"
        aria-label={t("nav.language")}
        value={active}
        onChange={handleChange}
        data-testid="language-switcher"
      >
        {supportedLocales.map((code) => (
          <option key={code} value={code}>
            {nativeNames[code]}
          </option>
        ))}
      </select>
    </label>
  );
}
