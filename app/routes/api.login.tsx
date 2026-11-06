import type { ActionFunctionArgs } from "react-router";

// Authentication is intentionally fail-closed until password hashing,
// persistent sessions, and the staff password setup flow are implemented.
export async function action(_args: ActionFunctionArgs) {
  return Response.json(
    { success: false, error: "Secure login is being configured. Please contact your system administrator." },
    { status: 503 }
  );
}
