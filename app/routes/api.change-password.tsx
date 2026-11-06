import type { ActionFunctionArgs } from "react-router";

// Customer self-service authentication is not available yet. Keep this endpoint
// closed rather than accepting caller-supplied customer IDs or weak legacy hashes.
export async function action(_args: ActionFunctionArgs) {
  return Response.json(
    { success: false, error: "Customer password changes are temporarily disabled until customer portal authentication is implemented." },
    { status: 503 }
  );
}
