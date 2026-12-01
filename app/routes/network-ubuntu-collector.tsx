import { Link, type LoaderFunctionArgs } from "react-router";
import OracleSetupCard from "../components/OracleSetupCard";
import CollectorHosts from "../components/CollectorHosts";
import { requireCollector, type CatalogEnv } from "../lib/collector-profiles.server";
import { useUiLanguage } from "../lib/use-ui-language";

export async function loader({ context, request }: LoaderFunctionArgs) {
  await requireCollector(context.cloudflare.env as CatalogEnv, request);
  return null;
}

export default function UbuntuCollector() {
  const { t } = useUiLanguage();
  return <main data-section-key="ubuntu-collector">
    <h1>{t("Ubuntu Collector")}</h1>
    <OracleSetupCard/>
    <CollectorHosts/>
    <Link to="/network/collector">{t("Vendor MIB & device profiles")}</Link>
  </main>;
}
