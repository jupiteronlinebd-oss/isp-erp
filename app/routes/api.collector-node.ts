import type { ActionFunctionArgs } from "react-router";
import { hostMachine } from "../lib/collector-operations.server";
export function action({ request, context }: ActionFunctionArgs) {
  return hostMachine(request, context.cloudflare.env);
}
