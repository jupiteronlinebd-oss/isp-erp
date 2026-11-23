import type {UiLanguage} from "../locales";
export function requestLanguage(cookie:string|null):UiLanguage {
  return /(?:^|;\s*)jupiter-ui-language=en(?:;|$)/.test(cookie||"")?"en":"bn";
}
