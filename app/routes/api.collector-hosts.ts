import type { LoaderFunctionArgs } from "react-router";
import { hasPermission, isSameOrigin } from "../lib/auth.server";
import { hostAdmin } from "../lib/collector-operations.server";
import { requireCollectorOperator } from "../lib/collector-profiles.server";
import { collectorReceiverPairs, collectorRetention, readCollectorTelemetry } from "../lib/collector-telemetry.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  const env = context.cloudflare.env;
  if (params.get("origins") === "receiver") {
    await requireCollectorOperator(env, request);
    return collectorReceiverPairs(env, request);
  }
  if (params.get("retention") === "receiver") {
    await requireCollectorOperator(env, request);
    return collectorRetention(env, request);
  }
  if (params.has("telemetry")) {
    const session = await requireCollectorOperator(env, request);
    if (["btrc","pppoe"].includes(params.get("telemetry") ?? "") && (!hasPermission(session, "btrc.dis.view") ||
        ((params.get("format") === "csv" || params.get("download") === "1") && !hasPermission(session, "btrc.dis.export")))) {
      throw new Response("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return readCollectorTelemetry(env, params);
  }
  return hostAdmin(request, env);
}
export async function action({ request, context }: LoaderFunctionArgs) {
  if (new URL(request.url).searchParams.get("origins") === "receiver") {
    if (request.method !== "POST" || !isSameOrigin(request))
      return new Response("Invalid origin configuration request", {status:403,headers:{"Cache-Control":"no-store"}});
    await requireCollectorOperator(context.cloudflare.env, request);
    return collectorReceiverPairs(context.cloudflare.env, request);
  }
  if (new URL(request.url).searchParams.get("retention") === "receiver") {
    if (request.method !== "POST" || !isSameOrigin(request))
      return new Response("Invalid retention request", {status:403,headers:{"Cache-Control":"no-store"}});
    await requireCollectorOperator(context.cloudflare.env, request);
    return collectorRetention(context.cloudflare.env, request);
  }
  return hostAdmin(request, context.cloudflare.env);
}
