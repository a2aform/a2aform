import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  isSupportedLocale,
  negotiateLocale,
  translate,
  type Locale,
} from "@a2aform/contracts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

const STORAGE_KEY = "a2aform.locale";
/**
 * Cookie mirroring the saved preference so the server can put the saved language
 * on <html lang> in the HTML it sends (localStorage is not sent with requests).
 * Display preference only; never used for identity.
 */
export const LOCALE_COOKIE = "a2aform_locale";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

function readCookieLocale(): string | null {
  try {
    const m = /(?:^|;\s*)a2aform_locale=([^;]*)/.exec(document.cookie);
    return m ? decodeURIComponent(m[1] ?? "") : null;
  } catch {
    return null;
  }
}

/** Writes the cookie only when it differs, so requests without a saved preference stay cookie-free. */
function syncLocaleCookie(saved: string | null): void {
  try {
    const current = readCookieLocale();
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    if (saved) {
      if (current !== saved) {
        document.cookie = `${LOCALE_COOKIE}=${encodeURIComponent(saved)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
      }
    } else if (current !== null) {
      document.cookie = `${LOCALE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
    }
  } catch {
    // Cookies unavailable: the server falls back to Accept-Language.
  }
}

export const LOCALE_LABELS: Record<Locale, string> = {
  "zh-CN": "简体中文",
  en: "English",
  ja: "日本語",
  es: "Español",
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
  locales: readonly Locale[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

/** A supported ?lang= query value wins over the saved preference and the browser language. */
export function queryLocale(): Locale | null {
  if (typeof window === "undefined") return null;
  try {
    const q = new URLSearchParams(window.location.search).get("lang");
    return q && isSupportedLocale(q) ? q : null;
  } catch {
    return null;
  }
}

/**
 * Mirrors the saved preference into the cookie on every load, including loads
 * with ?lang= (which do not change the saved preference). Returns the saved
 * supported preference, or null.
 */
function savedLocale(): Locale | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && isSupportedLocale(saved)) {
      syncLocaleCookie(saved);
      return saved;
    }
    syncLocaleCookie(null);
  } catch {
    // Ignore storage access errors in restricted browsers.
  }
  return null;
}

function detectInitialLocale(): Locale {
  const fromQuery = queryLocale();
  const saved = savedLocale();
  if (fromQuery) return fromQuery;
  if (saved) return saved;
  const navLang =
    typeof navigator !== "undefined"
      ? (navigator.languages?.join(",") || navigator.language)
      : undefined;
  return negotiateLocale(navLang, SUPPORTED_LOCALES, DEFAULT_LOCALE);
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
      const url = new URL(window.location.href);
      if (url.searchParams.has("lang")) {
        url.searchParams.set("lang", next);
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
    } catch {
      // Ignore storage access errors.
    }
    if (isSupportedLocale(next)) syncLocaleCookie(next);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const q = queryLocale();
      if (q) {
        setLocaleState(q);
      } else {
        const s = savedLocale();
        if (s) setLocaleState(s);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) =>
      translate(locale, key, vars),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, t, locales: SUPPORTED_LOCALES }),
    [locale, setLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used inside I18nProvider");
  }
  return ctx;
}

export function useOptionalLibI18n(): I18nContextValue | null {
  return useContext(I18nContext);
}
