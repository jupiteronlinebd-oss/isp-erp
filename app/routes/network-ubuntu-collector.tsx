import {DeviceWorkspace} from "./network-devices";
import {OltSwitchInspector} from "./network-olt-switch";
import {deviceContext, deviceInventory} from "../lib/device-workspace.server";
import {inventory} from "../lib/olt-switch-inventory.server";
import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import OracleSetupCard from "../components/OracleSetupCard";
import CollectorHosts from "../components/CollectorHosts";
import { requireCollectorOperator, canManageCollector, type CatalogEnv } from "../lib/collector-profiles.server";
import { useUiLanguage } from "../lib/use-ui-language";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as CatalogEnv;
  const staff=await requireCollectorOperator(env,request);
  const canViewCatalog=canManageCollector(env,staff);
  const panel=new URL(request.url).searchParams.get("controls");
  if(panel==="devices"||panel==="inspector"){
    try{
      const scope=await deviceContext(env,staff);
      if(panel==="devices")return {canViewCatalog,panel,devices:{...await deviceInventory(env,scope),canManageProfiles:canViewCatalog}};
      return {canViewCatalog,panel,inspector:{...await inventory(env,scope),showVendorProfiles:canViewCatalog&&scope.grant("olt","view")&&!scope.disabled.includes("action.vendor_profiles")}};
    }catch(e){
      if(e instanceof Response&&e.status>=500)throw e;
      if(!(e instanceof Response))throw e;
      return {canViewCatalog,panel,error:"Device controls are unavailable for this account."};
    }
  }
  return {canViewCatalog,panel:null};
}

export default function UbuntuCollector() {
  const data=useLoaderData<typeof loader>();
  const { t } = useUiLanguage();
  return <main data-section-key="ubuntu-collector">
    <h1>{t("Collector & Nodes")}</h1>
    <OracleSetupCard managed/>
    <nav aria-label={t("Device controls")} data-section-key="collector-device-controls">
      <Link to="?" aria-current={!data.panel?"page":undefined}>{t("Collector status")}</Link>{" · "}
      <Link to="?controls=devices" aria-current={data.panel==="devices"?"page":undefined}>{t("Device settings & commands")}</Link>{" · "}
      <Link to="?controls=inspector" aria-current={data.panel==="inspector"?"page":undefined}>{t("Live Inspector & Controls")}</Link>
    </nav>
    {data.error&&<p role="alert">{t(data.error)}</p>}
    {data.devices&&<DeviceWorkspace data={data.devices} oracle/>}
    {data.inspector&&<OltSwitchInspector initial={data.inspector} oracleHost/>}
    <CollectorHosts/>
    {data.canViewCatalog&&<Link to="/network/collector">{t("Vendor MIB & device profiles")}</Link>}
  </main>;
}
