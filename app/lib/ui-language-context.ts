import { createContext } from "react";
import type { UiLanguage } from "../locales";

export const UiLanguageContext = createContext<UiLanguage>("bn");
