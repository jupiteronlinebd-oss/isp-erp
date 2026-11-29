import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { buildLogAgentZip } from "../lib/log-agent-zip";
import receiver from "../../tools/oracle-receiver/app/receiver.py?raw";
import readme from "../../tools/oracle-receiver/portable/README.md?raw";
import ubuntu from "../../tools/oracle-receiver/portable/start-ubuntu.sh?raw";
import windows from "../../tools/oracle-receiver/portable/start-windows.ps1?raw";
import compose from "../../tools/oracle-receiver/portable/compose.yaml?raw";

const noCache = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function loader({ context, request }: LoaderFunctionArgs) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status:405, headers:{ ...noCache, Allow:"GET, HEAD" } });
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) return new Response(null, { status:401, headers:noCache });
  if (staff.role !== "admin" && staff.role !== "super_admin")
    return new Response(null, { status:403, headers:noCache });

  // Fixed, reviewed source files only. Do not add config, local data, archives or secrets.
  const archive = buildLogAgentZip([
    ["README.md", readme], ["app/receiver.py", receiver], ["start-ubuntu.sh", ubuntu],
    ["start-windows.ps1", windows], ["compose.yaml", compose],
  ]);
  return new Response(request.method === "HEAD" ? null : archive, {
    headers: {
      ...noCache,
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="jupiterbd-log-agent.zip"',
      "Content-Length": String(archive.byteLength),
    },
  });
}
