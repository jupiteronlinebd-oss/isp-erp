import { useContext } from "react";
import { translateText } from "../locales";
import { UiLanguageContext } from "../lib/ui-language-context";

type UiTextProps = { value: string; leadingSpace?: boolean; trailingSpace?: boolean };

export function UiText({ value, leadingSpace = false, trailingSpace = false }: UiTextProps) {
  const language = useContext(UiLanguageContext);
  return `${leadingSpace ? " " : ""}${translateText(value, language)}${trailingSpace ? " " : ""}`;
}
