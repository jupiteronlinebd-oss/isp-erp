import type { LoaderFunctionArgs } from "react-router";
import { hasPermission } from "../lib/auth.server";
import { hostAdmin } from "../lib/collector-operations.server";
import { requireCollectorOperator } from "../lib/collector-profiles.server";
import { readCollectorTelemetry } from "../lib/collector-telemetry.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  const env = context.cloudflare.env;
  if (params.has("telemetry")) {
    const session = await requireCollectorOperator(env, request);
    if (params.get("telemetry") === "btrc" && (!hasPermission(session, "btrc.dis.view") ||
        ((params.get("format") === "csv" || params.get("download") === "1") && !hasPermission(session, "btrc.dis.export")))) {
      throw new Response("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return readCollectorTelemetry(env, params);
  }
  return hostAdmin(request, env);
}
export function action({ request, context }: LoaderFunctionArgs) {
  return hostAdmin(request, context.cloudflare.env);
}
