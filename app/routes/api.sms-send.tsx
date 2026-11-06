import type { ActionFunctionArgs } from "react-router";

// SMS sending can incur cost and must require an authorized staff session.
export async function action(_args: ActionFunctionArgs) {
  return Response.json(
    { success: false, error: "SMS sending is temporarily disabled until staff authorization is enabled." },
    { status: 503 }
  );
}
