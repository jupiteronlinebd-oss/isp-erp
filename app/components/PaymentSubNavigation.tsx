import {Link,useRouteLoaderData} from "react-router";
import {visiblePublishedRouteKeys} from "../lib/published-route-visibility";
import {routeKey} from "../lib/ui-catalog";
import {useUiLanguage} from "../lib/use-ui-language";
import type {UiNavItem} from "../lib/ui-types";
import "../styles/payment-subnavigation.css";

export const PAYMENT_SETTINGS_PATH="/settings/payments";
export const PAYMENT_SETTLEMENTS_PATH="/billing/payment-settlements";

const links=[
  {id:"gateways",label:"Payment Gateways",bn:"পেমেন্ট গেটওয়ে",to:PAYMENT_SETTINGS_PATH},
  {id:"mfs",label:"MFS SMS",bn:"MFS SMS",to:PAYMENT_SETTINGS_PATH+"?view=mfs"},
  {id:"permissions",label:"ISP & Roles",bn:"ISP ও রোল",to:PAYMENT_SETTINGS_PATH+"?view=permissions"},
  {id:"settlements",label:"View Payment Settlements",bn:"পেমেন্ট সেটেলমেন্ট দেখুন",to:PAYMENT_SETTLEMENTS_PATH},
] as const;

type PaymentSection=typeof links[number]["id"];
type PaymentNavigationAccess={settings:boolean;mfs:boolean;settlements:boolean};
type PaymentNavProjection={customNav:boolean;navigation:{items:UiNavItem[]}};

export function paymentSettingsSection(search:string,mfs:boolean):Exclude<PaymentSection,"settlements">{
  const view=new URLSearchParams(search).get("view");
  return view==="permissions"?"permissions":view==="mfs"&&mfs?"mfs":"gateways";
}

export function PaymentSubNavigation({active,access}:{
  active:PaymentSection;access:PaymentNavigationAccess;
}){
  const {language}=useUiLanguage();
  const root=useRouteLoaderData<{ui?:PaymentNavProjection|null;extraNavReady?:boolean}>("root");
  const ui=root?.ui;
  // In a published custom menu, do not reintroduce routes hidden by a tenant
  // administrator or removed by the permission-projected navigation.
  const visibleKeys=ui?.customNav ? visiblePublishedRouteKeys(ui.navigation.items) : undefined;
  const visible=(path:string)=>root?.extraNavReady===true && (!visibleKeys || visibleKeys.has(routeKey(path)));
  const settings=access.settings&&visible(PAYMENT_SETTINGS_PATH);
  const settlements=access.settlements&&visible(PAYMENT_SETTLEMENTS_PATH);
  const available=links.filter(link=>link.id==="settlements"?settlements:
    settings&&(link.id!=="mfs"||access.mfs));
  if(!available.length)return null;
  const bn=language==="bn";
  return <nav className="payment-subnav" aria-label={bn?"পেমেন্ট নেভিগেশন":"Payment navigation"}>
    {available.map(link=><Link key={link.id} to={link.to} aria-current={active===link.id?"page":undefined}>
      {bn?link.bn:link.label}
    </Link>)}
  </nav>;
}
