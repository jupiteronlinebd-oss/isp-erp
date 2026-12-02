import type { LoaderFunctionArgs } from "react-router";
import { collectionEvidence } from "../lib/collector-operations.server";
export function loader({ request, context }: LoaderFunctionArgs) {
  return collectionEvidence(request, context.cloudflare.env);
}
