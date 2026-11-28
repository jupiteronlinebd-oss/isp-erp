import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { PaymentSettlementEngine } from "../lib/payment-settlement.server";

// A provider-specific, authenticated server adapter is intentionally not
// installed. Do not use request headers or a caller-supplied TrxID as proof.
// All observed legacy endpoints fail closed until sandbox acceptance.
export async function loader({request}:LoaderFunctionArgs){
 const compatibility=await PaymentSettlementEngine.dispatchLegacyPaybillRequest(request);
 return compatibility??new Response(null,{status:405,headers:{Allow:"POST","Cache-Control":"no-store"}});
}
export async function action({request}:ActionFunctionArgs) {
 const compatibility=await PaymentSettlementEngine.dispatchLegacyPaybillRequest(request);
 if(compatibility)return compatibility;
 // Preserve the original public quick-pay behavior.
 return Response.json(
   { success: false, error: "Online payment confirmation is temporarily disabled pending secure gateway verification." },
   { status: 503 }
 );
}
