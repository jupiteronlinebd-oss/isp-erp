import NmsPage from "./nms";

// One inventory and permission service powers both views. Only GIS/topology
// tools render here; Monitoring retains telemetry, optical health and charts.
export default function FiberGisPage(){return <NmsPage view="gis"/>;}
