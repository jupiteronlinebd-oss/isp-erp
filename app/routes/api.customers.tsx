import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";

// Customer records contain personal information. Keep this endpoint closed
// until role-based authentication and authorization are in place.
function unavailable() {
  return Response.json(
    { success: false, message: "Customer API temporarily unavailable while secure access control is configured." },
    { status: 503 }
  );
}
export async function loader(_args: LoaderFunctionArgs) { return unavailable(); }
export async function action(_args: ActionFunctionArgs) { return unavailable(); }
