import { en } from "./en";
import { bn } from "./bn";

export type UiLanguage = "bn" | "en";
export type MessageKey = keyof typeof en;

/** Built-in, deterministic UI language lookup. No browser translation service is used. */
export function t(key: MessageKey, language: UiLanguage): string {
  return (language === "bn" ? bn[key] : en[key]) || en[key];
}

/** Compatibility bridge while screens are migrated to stable message keys. */
const keyByEnglish = new Map<string, MessageKey>(
  (Object.keys(en) as MessageKey[]).map((key) => [en[key], key])
);

export function translateText(sourceEnglish: string, language: UiLanguage): string {
  if (language === "en") return sourceEnglish;
  const key = keyByEnglish.get(sourceEnglish);
  return key ? t(key, language) : sourceEnglish;
}
