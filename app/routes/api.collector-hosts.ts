import type { LoaderFunctionArgs } from "react-router";
import { hostAdmin } from "../lib/collector-operations.server";
export function loader({ request, context }: LoaderFunctionArgs) {
  return hostAdmin(request, context.cloudflare.env);
}
export const action = loader;
