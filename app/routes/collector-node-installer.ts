import { hostInstaller } from "../lib/collector-operations.server";
export const loader = ({ request }: { request: Request }) => hostInstaller(new URL(request.url).searchParams.get("os"));
