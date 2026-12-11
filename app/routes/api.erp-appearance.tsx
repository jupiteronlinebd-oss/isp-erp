import type { ActionFunctionArgs } from "react-router";
import {
  getStaffSession,
  hasPermission,
  isSameOrigin,
} from "../lib/auth.server";
import { appearanceKey, validAppearance, hydrateConnectionAppearance, storeConnectionAppearance } from "../lib/erp-appearance";
export async function action({ request, context }: ActionFunctionArgs) {
  const reply = (v: object, status: number) =>
    Response.json(v, {
      status,
      headers: { "Cache-Control": "private,no-store" },
    });
  if (request.method !== "POST" || !isSameOrigin(request))
    return reply({ error: "Invalid request." }, 403);
  const env = context.cloudflare.env as Env;
  let actor: Awaited<ReturnType<typeof getStaffSession>>;
  try {
    actor = await getStaffSession(env, request, false, { throwOnError: true });
  } catch {
    return reply({ error: "Session verification temporarily unavailable", retryable: true }, 503);
  }
  if (!actor) return reply({ error: "Please sign in again." }, 401);
  if (!hasPermission(actor, "settings.appearance.manage"))
    return reply({ error: "Appearance permission required." }, 403);
  const body = await request.json().catch(() => null);
  if (!validAppearance(body) || Object.hasOwn(body, "connectionButtonOverrides"))
    return reply({ error: "Invalid appearance settings." }, 400);
  // Older palette-only and full-Studio writers must not discard the switch preference.
  let studio = body.studio;
  let connectionButton = studio?.connectionButton ?? body.connectionButton;
  if ((!studio || !connectionButton) && body.revision) {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(appearanceKey).first<{ value: string }>();
    if (row) {
      try {
        const current: unknown = JSON.parse(row.value);
        if (!validAppearance(current) || current.revision !== body.revision)
          return reply({ error: "Another administrator saved changes. Reload the page." }, 409);
        if (!studio) studio = current.studio;
        connectionButton ??= hydrateConnectionAppearance(current).connectionButton;
      } catch {
        return reply({ error: "Stored appearance settings are invalid." }, 409);
      }
    }
  }
  const next = hydrateConnectionAppearance({
      hiddenHelp:[...new Set(body.hiddenHelp||[])],
      light: body.light,
      dark: body.dark,
      ...(studio ? { studio } : {}),
      ...(connectionButton ? { connectionButton } : {}),
      revision: crypto.randomUUID(),
    }),
    json = JSON.stringify(storeConnectionAppearance(next));
  const saved = body.revision
    ? await env.DB.prepare(
        "UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND json_extract(value,'$.revision')=?",
      )
        .bind(json, appearanceKey, body.revision)
        .run()
    : await env.DB.prepare(
        "INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)",
      )
        .bind(appearanceKey, json)
        .run();
  return saved.meta.changes
    ? reply({ appearance: next }, 200)
    : reply(
        { error: "Another administrator saved changes. Reload the page." },
        409,
      );
}
