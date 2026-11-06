import { createRequestHandler } from "react-router";
import { runAutoCleanup } from "../app/lib/cleanup";
import { runAutoSuspend } from "../app/lib/auto-suspend";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return requestHandler(request, {
      cloudflare: { env, ctx },
    });
  },
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const [cleanupResult, suspendResult] = await Promise.all([
      runAutoCleanup(env.DB),
      runAutoSuspend(env.DB),
    ]);
  },
} satisfies ExportedHandler<Env>;
