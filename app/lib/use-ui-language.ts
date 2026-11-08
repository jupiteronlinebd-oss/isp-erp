import { useEffect, useState } from "react";
import { translateText, type UiLanguage } from "../locales";

export function useUiLanguage() {
  const [language,setLanguage]=useState<UiLanguage>("bn");
  useEffect(()=>{
    const sync=()=>{const v=window.localStorage.getItem("jupiter-ui-language");if(v==="bn"||v==="en")setLanguage(v);};
    sync();window.addEventListener("jupiter-language-change",sync);
    return()=>window.removeEventListener("jupiter-language-change",sync);
  },[]);
  function toggle(){const next:UiLanguage=language==="bn"?"en":"bn";window.localStorage.setItem("jupiter-ui-language",next);document.documentElement.lang=next;setLanguage(next);window.dispatchEvent(new Event("jupiter-language-change"));}
  return {language,t:(value:string)=>translateText(value,language),toggle};
}
