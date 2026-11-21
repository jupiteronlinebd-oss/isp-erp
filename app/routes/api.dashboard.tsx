import type { LoaderFunctionArgs } from "react-router";
import { getDashboardStats } from "../lib/db";

export async function loader({ context }: LoaderFunctionArgs) {
  try {
    const env = context.cloudflare.env as Env;
    return Response.json({ success: true, data: await getDashboardStats(env.DB) });
  } catch (error) {
    console.error("Dashboard API error:", error instanceof Error ? error.message : String(error));
    return Response.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
