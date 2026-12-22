// A2A Form · G05 · 后台界面文案入口：公共键来自 fixtures/locales（G04 维护），后台专用键来自 worker/staff/messages。
import { readFileSync } from "node:fs";
import { LOCALES, type Locale } from "../../../../packages/forms/src/model.ts";
import { STAFF_MESSAGES, staffText } from "../../../worker/src/staff/messages.ts";

type Dict = Record<string, string>;

export function loadSharedDictionaries(): Record<Locale, Dict> {
  const out = {} as Record<Locale, Dict>;
  for (const l of LOCALES) {
    out[l] = JSON.parse(readFileSync(new URL("../../../../fixtures/locales/" + l + ".json", import.meta.url), "utf8"));
  }
  return out;
}

export type Translator = (key: string, vars?: Record<string, string | number>) => string;

export function translator(locale: Locale, shared?: Partial<Record<Locale, Dict>>): Translator {
  return (key, vars) => staffText(locale, key, vars ?? {}, shared);
}

export { STAFF_MESSAGES };
