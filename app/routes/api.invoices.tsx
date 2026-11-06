import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";

// Invoice data and payment status changes require authenticated, authorized staff.
function unavailable() {
  return Response.json(
    { success: false, message: "Invoice API temporarily unavailable while secure access control is configured." },
    { status: 503 }
  );
}
export async function loader(_args: LoaderFunctionArgs) { return unavailable(); }
export async function action(_args: ActionFunctionArgs) { return unavailable(); }
