export type WifiTier = "acs" | "cpe";
export type WifiHandoff = { tenantId:string; customerId:number; requestId:string; inventoryId:number; serial:string };
export type WifiAdapterResult = {state:"unsupported"} | {state:"accepted"; reference:string};

// A trusted installation binding must verify ownership of the serial and de-duplicate
// the request before starting its own authenticated WiFi change flow.
export interface WifiManagementAdapter {
  requestPasswordChange(request: WifiHandoff): Promise<WifiAdapterResult>;
}
export type WifiBindings = {
  GENIEACS_WIFI?: WifiManagementAdapter;
  ONU_CPE_WIFI?: WifiManagementAdapter;
};
export async function routeWifiChange(input:WifiHandoff | null, enabled:Record<WifiTier,boolean>, bindings:WifiBindings) {
  if (input) for (const tier of ["acs","cpe"] as const) {
    const adapter = tier === "acs" ? bindings.GENIEACS_WIFI : bindings.ONU_CPE_WIFI;
    if (!enabled[tier] || !adapter) continue;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Adapter response timed out")),8000);});
      const result=await Promise.race([adapter.requestPasswordChange(input),deadline]);
      if (result.state === "unsupported") continue;
      if (result.state === "accepted" && typeof result.reference === "string" && /^[A-Za-z0-9._:-]{1,120}$/.test(result.reference)) {
        return {mode:tier,reference:result.reference} as const;
      }
    } catch { /* An indeterminate handoff is reconciled by the technician. */ } finally {clearTimeout(timer);}
    return {mode:"ticket", uncertain:true} as const;
  }
  return {mode:"ticket", uncertain:false} as const;
}
export const wifiGuide = {
  en:"Connect to your home WiFi. Find Router or Default Gateway in the device’s network details. Open that address using the manufacturer’s secure sign-in method. Under Wireless or WiFi, choose your network, change its password, save, then reconnect your devices. If you lack admin access, wait for your technician. Keep router and WiFi passwords out of chat.",
  bn:"নিজের বাসার WiFi-তে সংযুক্ত হোন। ডিভাইসের নেটওয়ার্ক বিবরণে Router বা Default Gateway দেখুন। নির্মাতার নিরাপদ লগইন পদ্ধতিতে সেই ঠিকানা খুলুন। Wireless বা WiFi সেটিংসে নিজের নেটওয়ার্ক বেছে পাসওয়ার্ড বদলে সেভ করুন, তারপর ডিভাইসগুলো আবার সংযুক্ত করুন। অ্যাডমিন অ্যাক্সেস না থাকলে টেকনিশিয়ানের সহায়তা নিন। চ্যাটে রাউটার বা WiFi পাসওয়ার্ড লিখবেন না।"
};
