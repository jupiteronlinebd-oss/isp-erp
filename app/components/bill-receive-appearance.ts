import type { CSSProperties } from "react";
import { useRouteLoaderData } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { billReceiveResponsiveVars, safeBillReceiveDesign, type BillReceiveTextKey } from "../lib/bill-receive-design";

export function useBillReceiveAppearance(){
  const root = useRouteLoaderData<{ui?: {billReceiveDesign?: unknown} | null}>("root");
  const {language} = useUiLanguage();
  const design = safeBillReceiveDesign(root?.ui?.billReceiveDesign);
  return {
    style: billReceiveResponsiveVars(design) as CSSProperties,
    text: (key: BillReceiveTextKey) => design?.text?.[language]?.[key]?.trim() || undefined,
  };
}
