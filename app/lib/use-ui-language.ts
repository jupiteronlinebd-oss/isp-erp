import { useContext, useSyncExternalStore } from "react";
import { translateText, type UiLanguage } from "../locales";
import { UiLanguageContext } from "./ui-language-context";

const storageKey="jupiter-ui-language";
const notification="jupiter-language-change";
export function requestLanguage(cookie:string|null):UiLanguage {
  return /(?:^|;\s*)jupiter-ui-language=en(?:;|$)/.test(cookie||"")?"en":"bn";
}
function currentLanguage():UiLanguage {
  try{const saved=localStorage.getItem(storageKey);if(saved==="bn"||saved==="en")return saved;}catch{}
  return requestLanguage(document.cookie);
}
function subscribe(notify:()=>void){
  function changed(event:StorageEvent){if(event.key===storageKey||event.key===null)notify();}
  window.addEventListener(notification,notify);
  window.addEventListener("storage",changed);
  return ()=>{window.removeEventListener(notification,notify);window.removeEventListener("storage",changed);};
}
export function selectLanguage(language:UiLanguage){
  try{localStorage.setItem(storageKey,language);}catch{}
  document.cookie=storageKey+"="+language+"; Path=/; SameSite=Lax; Max-Age=31536000"+(location.protocol==="https:"?"; Secure":"");
  document.documentElement.lang=language;
  window.dispatchEvent(new Event(notification));
}
export function useUiLanguage() {
  const initial=useContext(UiLanguageContext);
  const language=useSyncExternalStore(subscribe,currentLanguage,()=>initial);
  return {language,t:(value:string)=>translateText(value,language),toggle:()=>selectLanguage(language==="bn"?"en":"bn"),select:selectLanguage};
}

