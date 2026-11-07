import type { ActionFunctionArgs } from "react-router";

/**
 * Bulk customer status changes only. Financial records, invoices, payments,
 * service credentials and network settings are intentionally out of scope.
 * Authentication and same-origin write checks are enforced by Worker middleware.
 */
export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  }
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  if (input.action !== "set-status") {
    return Response.json({ success: false, message: "Unsupported bulk action" }, { status: 400 });
  }
  const status = input.status;
  if (status !== "active" && status !== "inactive") {
    return Response.json({ success: false, message: "Status must be active or inactive" }, { status: 400 });
  }
  if (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 100) {
    return Response.json({ success: false, message: "Select between 1 and 100 customers" }, { status: 400 });
  }
  const ids = [...new Set(input.ids.map(value => Number(value)))];
  if (ids.length !== input.ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return Response.json({ success: false, message: "Customer IDs must be unique positive integers" }, { status: 400 });
  }

  const db = (context.cloudflare.env as Env).DB;
  const placeholders = ids.map(() => "?").join(",");
  const result = await db.prepare(
    "UPDATE customers SET status=?, updated_at=datetime('now') WHERE id IN (" + placeholders + ")"
  ).bind(status, ...ids).run();
  return Response.json(
    { success: true, message: "Customer status updated", updated: Number(result.meta?.changes || 0) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
