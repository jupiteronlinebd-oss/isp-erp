import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import NetworkPage from "./network";

export function loader({params}: LoaderFunctionArgs) {
  const section = params.section;
  if (section !== "setup" && section !== "live") throw new Response("Not Found", {status:404});
  return {section} as const;
}

export default function MikroTikTelemetryRoute() {
  const {section} = useLoaderData<typeof loader>();
  return <NetworkPage key={section} view={section}/>;
}
