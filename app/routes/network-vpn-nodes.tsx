import {useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {VpnNodeWorkspace,type VpnNodeBoard} from "../components/VpnNodeWorkspace";
import {loader as apiLoader,action as apiAction} from "./api.network.vpn-nodes";

// The page and JSON API share the same tenant, role and visibility checks.
export async function loader(args:LoaderFunctionArgs){
  const response=await apiLoader(args);
  if(response instanceof Response){if(!response.ok)throw response;return await response.json() as VpnNodeBoard;}
  return response as VpnNodeBoard;
}
export async function action(args:ActionFunctionArgs){return apiAction(args);}
export default function VpnNodes(){return <VpnNodeWorkspace initial={useLoaderData<typeof loader>()}/>;}
