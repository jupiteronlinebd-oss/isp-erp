import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import RouterTopologyPanel from "../components/RouterTopologyPanel";
import { loader as loadDiscovery } from "./network-olt-router-discovery";

export async function loader(args: LoaderFunctionArgs) {
  const { routers, registered, deviceLinks, assigned, topologyObservations, inferred, canViewNms } = await loadDiscovery(args);
  return { routers, registered, deviceLinks, assigned, observations: topologyObservations, inferred, canViewNms };
}

export default function RouterTopology() {
  const data = useLoaderData<typeof loader>();
  return <main><RouterTopologyPanel {...data}/></main>;
}
