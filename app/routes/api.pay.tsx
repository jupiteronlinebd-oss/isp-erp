import type { ActionFunctionArgs } from "react-router";

// Never trust a client-supplied transaction ID or amount as proof of payment.
// Re-enable only after server-to-server gateway verification and signature checks.
export async function action(_args: ActionFunctionArgs) {
  return Response.json(
    { success: false, error: "Online payment confirmation is temporarily disabled pending secure gateway verification." },
    { status: 503 }
  );
}
