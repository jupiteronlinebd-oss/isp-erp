import { json, type ActionFunctionArgs } from "@remix-run/cloudflare";
import { getStaffSession } from "../lib/auth.server";

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context.cloudflare.env as any;
  const session = await getStaffSession(env, request);
  if (!session) return json({ error: "Unauthorized" }, { status: 401 });

  const formData = await request.formData();
  const phone = formData.get("phone");
  const message = formData.get("message");

  if (!phone || !message) {
    return json({ error: "Missing fields" }, { status: 400 });
  }

  // Placeholder for real SMS gateway integration
  console.log(`[SMS-API] Sending to: ${phone}, Content: ${message}`);

  return json({ success: true, status: "queued" });
}
