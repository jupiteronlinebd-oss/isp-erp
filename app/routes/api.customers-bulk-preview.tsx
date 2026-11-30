import type { ActionFunctionArgs } from "react-router";
import { handleImport } from "../lib/client-import.server";

export function action({ request, context }: ActionFunctionArgs) {
  return handleImport(request, context.cloudflare.env);
}

