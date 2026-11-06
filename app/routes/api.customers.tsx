import type { LoaderFunctionArgs } from "react-router";
import { getCustomersPaginated } from "../lib/db";

/**
 * Admin-only customer directory.
 * The Worker enforces an authenticated admin session before this route runs.
 * Return only allowlisted profile fields; never expose portal credential columns.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const url = new URL(request.url);

  const rawPage = url.searchParams.get("page") ?? "1";
  const rawLimit = url.searchParams.get("limit") ?? "20";
  const page = Number(rawPage);
  const limit = Number(rawLimit);

  if (!/^[0-9]+$/.test(rawPage) || !Number.isSafeInteger(page) || page < 1) {
    return Response.json({ success: false, message: "Invalid page number" }, { status: 400 });
  }
  if (!/^[0-9]+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return Response.json({ success: false, message: "Limit must be between 1 and 50" }, { status: 400 });
  }

  const search = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const result = await getCustomersPaginated(env.DB, search, page, limit);

  return Response.json(
    { success: true, data: result.data, pagination: result.pagination },
    { headers: { "Cache-Control": "no-store" } }
  );
}
