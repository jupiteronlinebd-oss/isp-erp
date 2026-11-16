import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";

type CustomerLink = {
  id: number;
  customer_id?: number;
  customer_name?: string;
  ont_status?: string;
  ont_serial?: string;
  ont_id?: string;
  ont_name?: string;
};
type SplitterOutput = CustomerLink & { output_port_number: number; status?: string };
type Splitter = {
  id: number;
  name: string;
  split_ratio: string;
  output_count: number;
  outputs: SplitterOutput[];
  connected_customers: number;
};
type Pon = {
  id: number;
  pon_number: number;
  pon_name?: string;
  status?: string;
  total_customers?: number;
  direct_customers?: CustomerLink[];
  splitters?: Splitter[];
};
type Olt = {
  id: number;
  name: string;
  brand?: string;
  model?: string;
  ip_address?: string;
  status?: string;
  pons: Pon[];
  total_customers: number;
};
type Payload = {
  topology: Olt[];
  stats: { total_olts: number; total_pon_ports: number; total_splitters?: number; total_customers: number };
};

export async function loader() { return null; }

export default function NetworkPage({ view = "diagram" }: { view?: "diagram" | "mikrotik" } = {}) {
    const { t } = useUiLanguage();
    const isMikroTikView = view === "mikrotik";
const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [monitoring, setMonitoring] = useState<any>(null);
  const [monitorError, setMonitorError] = useState("");
  const [ingestData, setIngestData] = useState<any>(null);
  const [ingestRouter, setIngestRouter] = useState("");
  const [ingestRouterName, setIngestRouterName] = useState("");
  const [ingestExistingRouter, setIngestExistingRouter] = useState("");
  const [ingestDevices, setIngestDevices] = useState<number[]>([]);
  const [ingestToken, setIngestToken] = useState("");
  const [showIngestToken, setShowIngestToken] = useState(false);
  const [ingestBusy, setIngestBusy] = useState(false);
  const [ingestMessage, setIngestMessage] = useState("");
  const [interfaceRouter, setInterfaceRouter] = useState("");
  const [interfaceData, setInterfaceData] = useState<any>(null);
  const [interfaceError, setInterfaceError] = useState("");
  const [interfaceLoading, setInterfaceLoading] = useState(false);
  const [interfaceRefresh, setInterfaceRefresh] = useState(0);

  useEffect(() => {
    if (view !== "mikrotik") return;
    let active = true;
    const refresh = async () => {
      try {
        const r = await fetch("/api/network-ingest/status", { headers: { Accept: "application/json" }, cache: "no-store" });
        const j = await r.json();
        if (!r.ok || !j.success) throw new Error(j.error || "Telemetry setup load failed");
        if (active) { setIngestData(j); setIngestMessage(current => current === "Telemetry setup unavailable" ? "" : current); }
      } catch (e) {
        if (active) setIngestMessage(e instanceof Error ? e.message : "Telemetry setup unavailable");
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [view]);

  const addIngestRouter = async () => {
    if (!ingestRouterName.trim() && !ingestExistingRouter) { setIngestMessage("আগের MikroTik নির্বাচন করুন অথবা নতুন Router-এর নাম লিখুন।"); return; }
    setIngestBusy(true); setIngestMessage("");
    try {
      const r = await fetch("/api/network-ingest/routers", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ name: ingestRouterName.trim(), mikrotik_router_id: ingestExistingRouter ? Number(ingestExistingRouter) : null }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || "Router যোগ করা যায়নি।");
      setIngestRouterName(""); setIngestExistingRouter(""); setIngestRouter(String(j.router.id)); setIngestToken(""); setShowIngestToken(false); setIngestDevices([]);
      const refresh = await fetch("/api/network-ingest/status", { cache: "no-store" });
      const data = await refresh.json(); if (data.success) setIngestData(data);
      setIngestMessage("CGNAT-friendly telemetry router যোগ হয়েছে। এখন Token তৈরি করুন।");
    } catch(e) { setIngestMessage(e instanceof Error ? e.message : "Router যোগ করা যায়নি।"); }
    finally { setIngestBusy(false); }
  };

  const issueIngestToken = async () => {
    if (!ingestRouter) { setIngestMessage("আগে MikroTik Router নির্বাচন করুন।"); return; }
    setIngestBusy(true); setIngestToken(""); setIngestMessage("");
    try {
      const r = await fetch("/api/network-ingest/credentials", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ router_id: Number(ingestRouter), device_ids: ingestDevices }) });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.error || "Token তৈরি করা যায়নি।");
      setIngestToken(j.token);
      setIngestMessage("Token তৈরি হয়েছে। এখনই কপি করে Router-এর নিরাপদ Script-এ সংরক্ষণ করুন; পরে আর দেখানো হবে না।");
      const refresh = await fetch("/api/network-ingest/status", { cache: "no-store" });
      const data = await refresh.json(); if (data.success) setIngestData(data);
    } catch (e) { setIngestMessage(e instanceof Error ? e.message : "Token তৈরি করা যায়নি।"); }
    finally { setIngestBusy(false); }
  };

  // Existing telemetry routers do not need a new token to view the update template.
  // Select the sole registered router automatically; preserve explicit selections otherwise.
  const selectIngestRouter = (id: string) => {
    setIngestRouter(id);
    setIngestToken("");
    setShowIngestToken(false);
    setIngestDevices((ingestData?.mappings||[]).filter((m:any)=>String(m.router_id)===id).map((m:any)=>Number(m.device_id)));
  };
  useEffect(() => {
    if (view !== "mikrotik") return;
    const activeRouters=(ingestData?.routers||[]).filter((r:any)=>Number(r.is_active)===1);
    if(!ingestRouter&&activeRouters.length===1) {
      const id=String(activeRouters[0].id);
      setIngestRouter(id);
      setIngestDevices((ingestData?.mappings||[]).filter((m:any)=>String(m.router_id)===id).map((m:any)=>Number(m.device_id)));
    }
  },[ingestData,ingestRouter,view]);
  useEffect(() => {
    if (view !== "mikrotik") return;
    const activeRouters=(ingestData?.erpRouters||[]).filter((r:any)=>Number(r.is_active)===1);
    if(!interfaceRouter&&activeRouters.length) setInterfaceRouter(String(activeRouters[0].id));
  },[ingestData,interfaceRouter,view]);

  useEffect(() => {
    if (view !== "mikrotik") return;
    if(!interfaceRouter){setInterfaceData(null);return;}
    let active=true;
    const poll=async()=>{
      setInterfaceLoading(true);
      try{
        const r=await fetch("/api/mikrotik/interfaces?router_id="+encodeURIComponent(interfaceRouter),{headers:{Accept:"application/json"},cache:"no-store"});
        const j=await r.json();
        if(!r.ok||!j.success)throw new Error(j.error||"Interface polling failed");
        if(active){setInterfaceData(j);setInterfaceError("");}
      }catch(e){if(active)setInterfaceError(e instanceof Error?e.message:"Router interface data unavailable");}
      finally{if(active)setInterfaceLoading(false);}
    };
    void poll();
    const timer=window.setInterval(poll,60000);
    return()=>{active=false;window.clearInterval(timer);};
  },[interfaceRouter,interfaceRefresh,view]);

  useEffect(() => {
    if (view === "mikrotik") return;
    let active = true;
    fetch("/api/network-topology", { headers: { Accept: "application/json" }, cache: "no-store" })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok || !j.success) throw new Error(j.message || "Topology load failed");
        if (active) setData(j.data);
      })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : "ডেটা লোড হয়নি"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [view]);

  // Gateway and device ping must come from the live API-SSL monitor.
  // HTTPS telemetry heartbeat/token status is a separate channel and must not
  // decide whether Router-originated Ping is shown as live or unavailable.
  useEffect(() => {
    if (view !== "mikrotik") return;
    let active = true;
    const refreshMonitoring = async () => {
      try {
        const r = await fetch("/api/network-monitoring", {
          headers: { Accept: "application/json" },
          cache: "no-store"
        });
        const j = await r.json();
        if (!r.ok || !j.success) throw new Error(j.error || "Live RouterOS monitoring unavailable.");
        if (active) {
          setMonitoring({
            mode: j.mode === "live" && Array.isArray(j.targets) && j.targets.length ? "live" : "unconfigured",
            checked_at: j.checked_at || null,
            targets: Array.isArray(j.targets) ? j.targets : []
          });
          setMonitorError("");
        }
      } catch (e) {
        if (active) setMonitorError(e instanceof Error ? e.message : "Live RouterOS monitoring unavailable.");
      }
    };
    void refreshMonitoring();
    const timer = window.setInterval(refreshMonitoring, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [view]);

  const [ingestRosVersion, setIngestRosVersion] = useState<"7"|"6">("7");
  const currentRouterToken = ingestToken || "REUSE_EXISTING_TOKEN_FROM_ROUTER_SCRIPT";
  const ingestScript = ingestRouter ? (() => {
    const endpoint = window.location.origin + "/api/network-ingest/" + ingestRouter;
    const dateBlock = ingestRosVersion === "7" ? [
      ':local d [/system clock get date]',
      ':local t [/system clock get time]',
      ':if ([:len $d] != 10) do={ :error "RouterOS v7 date format unexpected; sync NTP first" }',
      ':local isoDate $d',      ':local stamp ($isoDate . "T" . $t . "+06:00")'
    ].join("\n") : [
      ':local d [/system clock get date]',
      ':local t [/system clock get time]',
      ':if ([:len $d] != 11) do={ :error "RouterOS v6 date format unexpected; sync NTP first" }',
      ':local mon [:pick $d 0 3]',
      ':local day [:pick $d 4 6]',
      ':local year [:pick $d 7 11]',
      ':local mm ""',
      ':if ($mon = "jan") do={ :set mm "01" }',
      ':if ($mon = "feb") do={ :set mm "02" }',
      ':if ($mon = "mar") do={ :set mm "03" }',
      ':if ($mon = "apr") do={ :set mm "04" }',
      ':if ($mon = "may") do={ :set mm "05" }',
      ':if ($mon = "jun") do={ :set mm "06" }',
      ':if ($mon = "jul") do={ :set mm "07" }',
      ':if ($mon = "aug") do={ :set mm "08" }',
      ':if ($mon = "sep") do={ :set mm "09" }',
      ':if ($mon = "oct") do={ :set mm "10" }',
      ':if ($mon = "nov") do={ :set mm "11" }',
      ':if ($mon = "dec") do={ :set mm "12" }',
      ':if ($mm = "") do={ :error "Unknown month; heartbeat not sent" }',
      ':local isoDate ($year . "-" . $mm . "-" . $day)',
      ':local stamp ($isoDate . "T" . $t . "+06:00")'
    ].join("\n");
    const lines = [
      `:local endpoint "${endpoint}"`,
      `:local token "${currentRouterToken}"`,
      dateBlock,
      ':local eventBase ($isoDate . "-" . $t)',
      ':local identity [:pick [/system identity get name] 0 64]',
      ':local board "unknown"',
      ':do { :set board [/system routerboard get model] } on-error={}',
      ':local version [/system resource get version]',
      ':local uptime [/system resource get uptime]',
      ':local cpu [/system resource get cpu-load]',
      ':local free [/system resource get free-memory]',
      ':local total [/system resource get total-memory]',
      ':local meta ("{\\"event_id\\":\\"meta-" . $eventBase . "\\",\\"event_type\\":\\"router_snapshot\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"identity\\":\\"" . $identity . "\\",\\"board_name\\":\\"" . $board . "\\",\\"routeros_version\\":\\"" . $version . "\\",\\"uptime\\":\\"" . $uptime . "\\",\\"cpu_load\\":" . $cpu . ",\\"free_memory\\":" . $free . ",\\"total_memory\\":" . $total . "}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$meta check-certificate=yes output=none',
      ':local hb ("{\\"event_id\\":\\"hb-" . $eventBase . "\\",\\"event_type\\":\\"heartbeat\\",\\"timestamp\\":\\"" . $stamp . "\\"}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$hb check-certificate=yes output=none'
    ];
    // Resolve the active default route once so every ping sample carries the actual egress metadata.
    // Prefer the route's configured preferred source; otherwise use an address assigned to its WAN interface.
    lines.push(
      ':local gateway ""',
      ':local routeId ""',
      ':local immediate ""',
      ':local wanIf ""',
      ':local sourceIp ""',
      // WAN lookup failures must not interrupt the previously working built-in pings.
      ':do {',
      ':local routeRows [/ip route print as-value where dst-address="0.0.0.0/0" active=yes]',
      ':foreach routeRow in=$routeRows do={ :local candidateImmediate ($routeRow->"immediate-gw"); :local candidateGateway ($routeRow->"gateway"); :if ($gateway = "" && $candidateImmediate != "" && $candidateGateway != "") do={ :set routeId ($routeRow->".id"); :set immediate $candidateImmediate; :set gateway $candidateGateway; :local pct [:find $candidateImmediate "%"]; :if ([:typeof $pct] != "nil") do={ :set gateway [:pick $candidateImmediate 0 $pct]; :set wanIf [:pick $candidateImmediate ($pct + 1) [:len $candidateImmediate]] } } }',
      ':if ($wanIf = "" && $routeId != "") do={ :local gwStatus ""; :do { :set gwStatus [/ip route get $routeId gateway-status] } on-error={}; :local viaPos [:find $gwStatus "via "]; :if ([:typeof $viaPos] != "nil") do={ :set wanIf [:pick $gwStatus ($viaPos + 4) [:len $gwStatus]] } }',
      ':if ($routeId != "") do={ :local preferred ""; :do { :set preferred [/ip route get $routeId pref-src] } on-error={}; :if ($preferred != "" && $preferred != "0.0.0.0") do={ :set sourceIp $preferred } }',
      ':if ($sourceIp = "" && $wanIf != "") do={ :local wanAddresses [/ip address print as-value where interface=$wanIf]; :foreach addressRow in=$wanAddresses do={ :if ($sourceIp = "") do={ :local rawAddress ($addressRow->"address"); :local slash [:find $rawAddress "/"]; :if ([:typeof $slash] != "nil") do={ :set sourceIp [:pick $rawAddress 0 $slash] } else={ :set sourceIp $rawAddress } } } }',
      '} on-error={ :log warning "JupiterBD: WAN route lookup failed; ping continues" }',
      // RouterOS v7 resolves default route gateways in the read-only
      // /routing route table as ip%interface. /ip route may omit this value.
      // Match the existing gateway and main table; never infer an interface.
      ...(ingestRosVersion === "7" ? [
        ':if ($wanIf = "" && $gateway != "") do={ :do { :local resolvedRoutes [/routing route print as-value where dst-address="0.0.0.0/0" active=yes]; :foreach resolved in=$resolvedRoutes do={ :if ($wanIf = "") do={ :local rtTable [:tostr ($resolved->"routing-table")]; :local immediateText [:tostr ($resolved->"immediate-gw")]; :local pct [:find $immediateText "%"]; :if (($rtTable = "main" || $rtTable = "") && [:typeof $pct] != "nil") do={ :local actualGateway [:pick $immediateText 0 $pct]; :if ($actualGateway = $gateway) do={ :set wanIf [:pick $immediateText ($pct + 1) [:len $immediateText]] } } } } } on-error={ :log warning "JupiterBD: resolved WAN route unavailable; ping continues" } }'
      ] : []),
      // RouterOS v7 may return an immediate gateway without "%interface".
      // An existing gateway ARP neighbor exposes the actual egress interface.
      // This is a read-only fallback: no routes, ARP entries, or IPs are changed.
      ':if ($wanIf = "" && $gateway != "") do={ :do { :local arpRows [/ip arp print as-value where address=$gateway]; :foreach arpRow in=$arpRows do={ :if ($wanIf = "") do={ :local arpIf ($arpRow->"interface"); :if ([:typeof $arpIf] = "str" && $arpIf != "") do={ :set wanIf $arpIf } } } } on-error={ :log warning "JupiterBD: WAN interface ARP discovery unavailable" } }',
      // The ping source is an observed IP assigned on that interface, never
      // guessed from a gateway subnet and never written to the router.
      ':if ($sourceIp = "" && $wanIf != "") do={ :do { :local wanAddresses [/ip address print as-value where interface=$wanIf]; :foreach addressRow in=$wanAddresses do={ :if ($sourceIp = "") do={ :local rawAddress [:tostr ($addressRow->"address")]; :if ($rawAddress != "") do={ :local slash [:find $rawAddress "/"]; :if ([:typeof $slash] != "nil") do={ :set sourceIp [:pick $rawAddress 0 $slash] } else={ :set sourceIp $rawAddress } } } } } on-error={ :log warning "JupiterBD: WAN source IP discovery unavailable" } }'
    );
    // RouterOS v7 read-only fallback when route/ARP did not expose an
    // egress interface. Match a real configured IPv4 address against the
    // observed gateway subnet. Do NOT guess an IP from the gateway.
    // Ambiguous multiple subnet matches intentionally yield no source.
    // No changes to ping targets, token, router configuration, or schedule.
    if (ingestRosVersion === "7") {
      lines.push(
        ':if ($sourceIp = "" && $gateway != "") do={ :do {',
        ':local gwIp [:toip $gateway]',
        ':if ([:typeof $gwIp] = "ip") do={',
        ':local matchedIp ""',
        ':local matchedIf ""',
        ':local matchCount 0',
        ':foreach addressRow in=[/ip address print as-value] do={',
        ':do {',
        ':local cidr [:tostr ($addressRow->"address")]',
        ':local slash [:find $cidr "/"]',
        ':if ([:typeof $slash] != "nil") do={',
        ':local hostText [:pick $cidr 0 $slash]',
        ':local prefixNum [:tonum [:pick $cidr ($slash + 1) [:len $cidr]]]',
        ':local hostIp [:toip $hostText]',
        ':if ([:typeof $hostIp] = "ip" && [:typeof $prefixNum] = "num") do={',
        ':if ($prefixNum >= 1 && $prefixNum <= 32) do={',
        ':local shiftBits (32 - $prefixNum)',
        ':if (($gwIp >> $shiftBits) = ($hostIp >> $shiftBits)) do={',
        ':set matchCount ($matchCount + 1)',
        ':set matchedIp $hostText',
        ':set matchedIf [:tostr ($addressRow->"interface")]',
        '} } } }',
        '} on-error={}',
        '}',
        ':if ($matchCount = 1) do={ :set sourceIp $matchedIp; :if ($wanIf = "") do={ :set wanIf $matchedIf } }',
        '}',
        '} on-error={ :log warning "JupiterBD: source subnet lookup failed; ping continues" } }'
      );
    }
    // Resolve service hostnames on the MikroTik itself. Fixed anycast/CDN IPs
    // can route to a distant or non-ICMP-responsive edge; DNS resolution keeps
    // each probe aligned with the endpoint the router is actually using.
    const pingTargets = [
      { key: "google", address: "google.com", resolve: true },
      { key: "facebook", address: "facebook.com", resolve: true },
      { key: "youtube", address: "youtube.com", resolve: true },
      { key: "whatsapp", address: "whatsapp.com", resolve: true },
      { key: "imo", address: "imo.im", resolve: true },
      { key: "cloudflare", address: "cloudflare.com", resolve: true }
    ];
    pingTargets.forEach((target, index) => {
      const n = index + 1;
      lines.push(
        `:local addr${n} "${target.address}"`,
        ...(target.resolve ? [`:do { :set addr${n} [:resolve "${target.address}"] } on-error={ :set addr${n} "" }`] : []),
        `:local pingResult${n} [:toarray ""]`,
        `:if ($addr${n} != "") do={ :do { :if ($sourceIp != "") do={ :set pingResult${n} [/ping address=$addr${n} count=3 as-value src-address=$sourceIp] } else={ :set pingResult${n} [/ping address=$addr${n} count=3 as-value] } } on-error={ :set sourceIp ""; :do { :set pingResult${n} [/ping address=$addr${n} count=3 as-value] } on-error={ :set addr${n} ""; :log warning "JupiterBD: ${target.key} ping failed" } } }`,
        `:local received${n} 0`,
        `:local totalNs${n} 0`,
        `:foreach reply${n} in=$pingResult${n} do={ :if ([:typeof ($reply${n}->"time")] != "nothing") do={ :set received${n} ($received${n} + 1); :set totalNs${n} ($totalNs${n} + [:tonsec ($reply${n}->"time")]) } }`,
        `:local latency${n} "null"`,
        `:if ($received${n} > 0) do={ :local avgUs${n} (($totalNs${n} / $received${n}) / 1000); :local wholeMs${n} ($avgUs${n} / 1000); :local fracMs${n} ($avgUs${n} % 1000); :local fracText${n} [:tostr $fracMs${n}]; :if ([:len $fracText${n}] = 1) do={ :set fracText${n} ("00" . $fracText${n}) }; :if ([:len $fracText${n}] = 2) do={ :set fracText${n} ("0" . $fracText${n}) }; :set latency${n} [:tostr ($wholeMs${n} . "." . $fracText${n})] }`,
        `:local state${n} "offline"`,
        `:if ($received${n} > 0) do={ :set state${n} "online" }`,
        `:local loss${n} ((3 - $received${n}) * 100 / 3)`,
        // Unresolved hostnames must not be reported as 100% packet loss.
        `:if ($addr${n} != "") do={`,
        `:local pg${n} ("{\\\"event_id\\\":\\\"pg-${target.key}-" . $eventBase . "\\\",\\\"event_type\\\":\\\"ping_sample\\\",\\\"timestamp\\\":\\\"" . $stamp . "\\\",\\\"target_key\\\":\\\"${target.key}\\\",\\\"target_address\\\":\\\"" . $addr${n} . "\\\",\\\"source_ip\\\":\\\"" . $sourceIp . "\\\",\\\"destination_ip\\\":\\\"" . $addr${n} . "\\\",\\\"wan_interface\\\":\\\"" . $wanIf . "\\\",\\\"gateway_ip\\\":\\\"" . $gateway . "\\\",\\\"status\\\":\\\"" . $state${n} . "\\\",\\\"latency_ms\\\":" . $latency${n} . ",\\\"packet_loss\\\":" . $loss${n} . "}")`,
        `/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$pg${n} check-certificate=yes output=none`,
        `}`,
      );
    });
    lines.push(
      ':local wanState "down"',
      ':local wanIds [/interface find name=$wanIf]',
      ':if ([:len $wanIds] > 0) do={ :if ([/interface get [:pick $wanIds 0] running] = true) do={ :set wanState "up" } }',
      ':if ($wanIf != "") do={',
      ':local wanEvent ("{\\"event_id\\":\\"wan-" . $eventBase . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"" . $wanIf . "\\",\\"link_type\\":\\"wan\\",\\"status\\":\\"" . $wanState . "\\"}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$wanEvent check-certificate=yes output=none',
      '}',
      ':local gwResult [:toarray ""]',
      ':local gwProbeOk true',
      ':if ($gateway != "") do={ :do { :if ($sourceIp != "") do={ :set gwResult [/ping address=$gateway count=3 as-value src-address=$sourceIp] } else={ :set gwResult [/ping address=$gateway count=3 as-value] } } on-error={ :set sourceIp ""; :do { :set gwResult [/ping address=$gateway count=3 as-value] } on-error={ :set gwProbeOk false; :log warning "JupiterBD: gateway ping failed" } } } else={ :set gwProbeOk false }',
      ':local gwReceived 0',
      ':local gwTotalNs 0',
      ':foreach gwReply in=$gwResult do={ :if ([:typeof ($gwReply->"time")] != "nothing") do={ :set gwReceived ($gwReceived + 1); :set gwTotalNs ($gwTotalNs + [:tonsec ($gwReply->"time")]) } }',
      ':local gwLatency "null"',
      ':if ($gwReceived > 0) do={ :local gwAvgUs (($gwTotalNs / $gwReceived) / 1000); :local gwWholeMs ($gwAvgUs / 1000); :local gwFracMs ($gwAvgUs % 1000); :local gwFracText [:tostr $gwFracMs]; :if ([:len $gwFracText] = 1) do={ :set gwFracText ("00" . $gwFracText) }; :if ([:len $gwFracText] = 2) do={ :set gwFracText ("0" . $gwFracText) }; :set gwLatency [:tostr ($gwWholeMs . "." . $gwFracText)] }',
      ':local gwState "down"',
      ':if ($gwReceived > 0) do={ :set gwState "up" }',
      ':local gwPingState "offline"',
      ':if ($gwReceived > 0) do={ :set gwPingState "online" }',
      ':local gwLoss ((3 - $gwReceived) * 100 / 3)',
      // Never invent a gateway outage if no active gateway was identified or the probe failed.
      ':if ($gwProbeOk) do={',
      ':local gwPing ("{\\\"event_id\\\":\\\"pg-gateway-" . $eventBase . "\\\",\\\"event_type\\\":\\\"ping_sample\\\",\\\"timestamp\\\":\\\"" . $stamp . "\\\",\\\"target_key\\\":\\\"gateway\\\",\\\"target_address\\\":\\\"" . $gateway . "\\\",\\\"source_ip\\\":\\\"" . $sourceIp . "\\\",\\\"destination_ip\\\":\\\"" . $gateway . "\\\",\\\"wan_interface\\\":\\\"" . $wanIf . "\\\",\\\"gateway_ip\\\":\\\"" . $gateway . "\\\",\\\"status\\\":\\\"" . $gwPingState . "\\\",\\\"latency_ms\\\":" . $gwLatency . ",\\\"packet_loss\\\":" . $gwLoss . "}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$gwPing check-certificate=yes output=none',
      ':local gwEvent ("{\\"event_id\\":\\"gw-" . $eventBase . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"default-gateway\\",\\"link_type\\":\\"gateway\\",\\"status\\":\\"" . $gwState . "\\"}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$gwEvent check-certificate=yes output=none',
      '}'
    );
    lines.push(
      ':local ifIndex 0',
      ':foreach iface in=[/interface find] do={',
      ':set ifIndex ($ifIndex + 1)',
      ':if ($ifIndex <= 50) do={',
      ':local ifName [/interface get $iface name]',
      ':local ifRunning [/interface get $iface running]',
      ':local ifState "down"',
      ':if ($ifRunning = true) do={ :set ifState "up" }',
      ':local ifPayload ("{\\"event_id\\":\\"if-" . $eventBase . "-" . $ifIndex . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"" . $ifName . "\\",\\"link_type\\":\\"interface\\",\\"status\\":\\"" . $ifState . "\\"}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$ifPayload check-certificate=yes output=none',
      '}',
      '}'
    );
    // RouterOS v7: send router-wide aggregate RX/TX with the same authenticated telemetry token.
    // This supplements heartbeat and is intentionally not presented as per-subscriber usage.
    lines.push(
      ':global jupiterTrafficRx 0',
      ':global jupiterTrafficTx 0',
      '/interface monitor-traffic aggregate once do={ :global jupiterTrafficRx; :global jupiterTrafficTx; :set jupiterTrafficRx $"received-bits-per-second"; :set jupiterTrafficTx $"sent-bits-per-second" }',
      ':local trafficRx [:tonum $jupiterTrafficRx]',
      ':local trafficTx [:tonum $jupiterTrafficTx]',
      ':local trafficEvent ("{\\"event_id\\":\\"traffic-" . $eventBase . "\\",\\"event_type\\":\\"traffic_sample\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"aggregate\\",\\"rx_bps\\":" . $trafficRx . ",\\"tx_bps\\":" . $trafficTx . "}")',
      '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$trafficEvent check-certificate=yes output=none'
    );
    // Dynamic custom targets are polled only by the updated RouterOS v7 script.
    // Appended after built-in pings and traffic: errors must not interrupt telemetry.
    if (ingestRosVersion === "7") {
      lines.push(String.raw`:do {
 :local targetResponse [/tool fetch url=($endpoint . "/ping-targets") mode=https http-method=get http-header-field=("Authorization: Bearer " . $token) check-certificate=yes output=user as-value]
 :local targetConfig [:deserialize from=json value=($targetResponse->"data") options=json.no-string-conversion]
 :local customCount 0
 :foreach site in=($targetConfig->"targets") do={
  :if ($customCount < 12) do={
   :set customCount ($customCount + 1)
   :local siteKey [:tostr ($site->"target_key")]
   :local siteAddress [:tostr ($site->"address")]
   :local probeAddr ""
   :do { :local ipAddr [:toip $siteAddress]; :if ([:typeof $ipAddr] = "ip") do={ :set probeAddr [:tostr $ipAddr] } } on-error={}
   :if ($probeAddr = "") do={ :do { :set probeAddr [:tostr [:resolve $siteAddress]] } on-error={ :set probeAddr "" } }
   :if ($probeAddr != "" && [:pick $siteKey 0 7] = "custom_") do={
    :local siteReplies [:toarray ""]
    :if ($sourceIp != "") do={
     :do { :set siteReplies [/ping address=$probeAddr count=3 as-value src-address=$sourceIp] } on-error={ :set siteReplies [/ping address=$probeAddr count=3 as-value] }
    } else={ :set siteReplies [/ping address=$probeAddr count=3 as-value] }
    :local got 0
    :local ns 0
    :foreach reply in=$siteReplies do={
     :if ([:typeof ($reply->"time")] != "nothing") do={ :set got ($got + 1); :set ns ($ns + [:tonsec ($reply->"time")]) }
    }
    :local latency "null"
    :if ($got > 0) do={
     :local avgUs (($ns / $got) / 1000)
     :local msWhole ($avgUs / 1000)
     :local msPart ($avgUs % 1000)
     :local partText [:tostr $msPart]
     :if ([:len $partText] = 1) do={ :set partText ("00" . $partText) }
     :if ([:len $partText] = 2) do={ :set partText ("0" . $partText) }
     :set latency ($msWhole . "." . $partText)
    }
    :local state "offline"
    :if ($got > 0) do={ :set state "online" }
    :local loss ((3 - $got) * 100 / 3)
    :local event ("{\"event_id\":\"pg-" . $siteKey . "-" . $eventBase . "\",\"event_type\":\"ping_sample\",\"timestamp\":\"" . $stamp . "\",\"target_key\":\"" . $siteKey . "\",\"target_address\":\"" . $probeAddr . "\",\"configured_address\":\"" . $siteAddress . "\",\"source_ip\":\"" . $sourceIp . "\",\"destination_ip\":\"" . $probeAddr . "\",\"wan_interface\":\"" . $wanIf . "\",\"gateway_ip\":\"" . $gateway . "\",\"status\":\"" . $state . "\",\"latency_ms\":" . $latency . ",\"packet_loss\":" . $loss . "}")
    /tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$event check-certificate=yes output=none
   }
  }
 }
} on-error={}`);
    }
    return lines.join("\n");
  })() : "";
  const card: CSSProperties = { background: "#fff", border: "1px solid #e5eaf2", borderRadius: 14, padding: 16 };
  const statusColor = (s?: string) => {
    const v = (s || "unknown").toLowerCase();
    return v === "online" || v === "active" || v === "connected" ? "#15966b"
      : v === "offline" || v === "inactive" || v === "disconnected" ? "#dc5656" : "#8792a6";
  };
  const aggregateTrafficSamples = (ingestData?.trafficSamples || []).filter((sample: any) => String(sample.interface_name || "").toLowerCase() === "aggregate");
  const latestAggregateTraffic = aggregateTrafficSamples[0] || null;
  const formatAggregateRate = (bps: number) => {
    const value = Number(bps);
    if (!Number.isFinite(value) || value < 0) return "—";
    if (value >= 1_000_000_000) return (value / 1_000_000_000).toFixed(2) + " Gbps";
    if (value >= 1_000_000) return (value / 1_000_000).toFixed(2) + " Mbps";
    if (value >= 1_000) return (value / 1_000).toFixed(2) + " Kbps";
    return value.toFixed(0) + " bps";
  };  const customerPill = (c: CustomerLink, key: string) => (
    <span className="nt-customer" key={key}>
      <i className="nt-dot" style={{ background: statusColor(c.ont_status) }} />
      {c.customer_name || c.ont_name || "Customer"}
      {c.ont_serial ? " · " + c.ont_serial : ""}
      {" · " + (c.ont_status || "Unknown")}
    </span>
  );

  // This is observed ingestion evidence, not confirmation that a new script is installed.
  // pingHistory is sorted by ERP receipt time, newest first, and limited to 100 rows.
  const latestPingByRouter = new Map<number, any>();
  for (const sample of (ingestData?.pingHistory || [])) {
    const routerId = Number(sample.router_id);
    if (!latestPingByRouter.has(routerId)) latestPingByRouter.set(routerId, sample);
  }
  const parseReceivedAtUtc = (value: unknown) => {
    const raw = String(value || "").trim();
    const iso = raw.replace(" ", "T");
    const normalized = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(iso) ? iso : iso + "Z";
    const timestamp = Date.parse(normalized);
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const latestRouterPingEvidence = Array.from(latestPingByRouter.values()).map((sample: any) => {
    const receivedTime = parseReceivedAtUtc(sample.received_at);
    const fresh = receivedTime !== null && Date.now() >= receivedTime && Date.now() - receivedTime <= 180000;
    const sourceRecorded = Boolean(String(sample.source_ip || "").trim());
    const gatewayRecorded = Boolean(String(sample.gateway_ip || "").trim());
    const destAddress = String(sample.destination_ip || sample.target_address || "").trim();
    const destinationRecorded = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(destAddress) && destAddress.split(".").every(part => Number(part) <= 255);
    return { sample, fresh, sourceRecorded, gatewayRecorded, destinationRecorded, verified: fresh && sourceRecorded && gatewayRecorded && destinationRecorded };
  });

  return <div style={{ color: "#17233d" }}>
    <style>{`.nt-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:18px 0}.nt-stat{background:#fff;border:1px solid #e5eaf2;border-radius:12px;padding:15px}.nt-flow{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;padding:20px 8px}.nt-node{min-width:130px;text-align:center;border:1px solid #dce5f1;border-radius:12px;padding:14px;background:#f8faff}.nt-arrow{font-size:22px;color:#8090a8}.nt-olt{border:1px solid #dce5f1;border-radius:13px;padding:15px;margin-top:14px;background:#fff}.nt-pon{background:#f7f9fd;border:1px solid #e5eaf2;border-radius:10px;padding:12px;margin-top:10px}.nt-splitter{background:#fff;border:1px dashed #cbd5e1;border-radius:9px;padding:10px;margin:10px 0 0 12px}.nt-customer{display:inline-flex;gap:6px;align-items:center;background:#fff;border:1px solid #e5eaf2;border-radius:20px;padding:6px 9px;margin:5px 5px 0 0;font-size:12px}.nt-dot{width:8px;height:8px;border-radius:50%;display:inline-block}@media(max-width:760px){.nt-grid{grid-template-columns:repeat(2,minmax(0,1fr)}}@media(max-width:600px){.nt-flow{gap:6px}.nt-node{min-width:100px;padding:10px;font-size:12px}.nt-arrow{font-size:16px}}`}</style>

    {isMikroTikView ? (
      <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:14}}>
        <div><div style={{fontSize:12,color:"#78869d"}}>NETWORK OPERATIONS</div><h1 style={{fontSize:25,margin:"3px 0 5px"}}>MikroTik Telemetry &amp; Monitoring</h1><p style={{margin:0,color:"#78869d"}}>CGNAT HTTPS telemetry · router status, ping history, ports and live traffic</p></div>
        <button onClick={() => location.reload()} style={{ padding: "10px 14px", border: "1px solid #dce4ef", background: "#fff", borderRadius: 9 }}>↻ Refresh</button>
      </header>
    ) : (
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div><h1 style={{ fontSize: 25, margin: "0 0 5px" }}>{t("Network Diagram")}</h1><p style={{ margin: 0, color: "#78869d" }}>OLT → PON → Splitter → ONU → Customer topology</p></div>
        <a href="/network/ip-management" style={{ padding: "10px 14px", border: "1px solid #dce4ef", background: "#fff", borderRadius: 9, textDecoration: "none", color: "#941b81", fontWeight: 650 }}>{t("IP Management")}</a>
        <a href="/modules/network" style={{padding:"10px 14px",border:"1px solid #b7daca",background:"#eaf8f1",borderRadius:9,textDecoration:"none",color:"#08664d",fontWeight:700}}>OLT / Switch Auto Discovery &amp; CRUD</a>
        <button onClick={() => location.reload()} style={{ padding: "10px 14px", border: "1px solid #dce4ef", background: "#fff", borderRadius: 9 }}>↻ Refresh</button>
      </div>
    )}
    {isMikroTikView ? <>
    <section id="mikrotik-agent-setup" style={{ ...card, marginTop: 16, scrollMarginTop: 18 }}>
      <h2 style={{fontSize:18,margin:"0 0 5px"}}>{t("Cloudflare HTTPS Telemetry Setup")}</h2>
      <p style={{fontSize:12,color:"#78869d",margin:"0 0 12px"}}>CGNAT/Private IP friendly: Router নিজে HTTPS দিয়ে Cloudflare-এ heartbeat ও device status পাঠাবে। কোনো inbound UDP বা public router port দরকার নেই।</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:8,marginBottom:12}}>
        <select value={ingestExistingRouter} onChange={e=>setIngestExistingRouter(e.target.value)} style={{minWidth:0,padding:10,border:"1px solid #dce4ef",borderRadius:8,background:"#fff"}}>
          <option value="">আগের MikroTik inventory থেকে নির্বাচন (optional)</option>
          {(ingestData?.erpRouters||[]).map((r:any)=><option key={r.id} value={r.id}>{r.name} · {r.host}:{r.port}</option>)}
        </select>
        <input value={ingestRouterName} onChange={e=>setIngestRouterName(e.target.value)} placeholder="নতুন Router হলে নাম লিখুন" style={{minWidth:0,padding:10,border:"1px solid #dce4ef",borderRadius:8}}/>
        <button disabled={ingestBusy||(!ingestRouterName.trim()&&!ingestExistingRouter)} onClick={addIngestRouter} style={{padding:"10px 14px",border:"1px solid #dce4ef",borderRadius:8,background:"#fff",fontWeight:650}}>{t("Add CGNAT Router")}</button>
      </div>
      <p style={{fontSize:11,color:"#78869d",marginTop:-4}}>আগে MikroTik Servers-এ Router যোগ করা থাকলে সেটি নির্বাচন করুন—নতুন duplicate inventory record তৈরি হবে না।</p>
      <label style={{fontSize:12,fontWeight:650}}>MikroTik Router
        <select value={ingestRouter} onChange={e=>selectIngestRouter(e.target.value)} style={{display:"block",width:"100%",padding:10,marginTop:5,border:"1px solid #dce4ef",borderRadius:8}}>
          <option value="">Router নির্বাচন করুন</option>
          {(ingestData?.routers||[]).filter((r:any)=>r.is_active).map((r:any)=><option key={r.id} value={r.id}>{r.name} · HTTPS</option>)}
        </select>
      </label>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:14,flexWrap:"wrap"}}>
        <strong style={{fontSize:13}}>Registered Routers ({(ingestData?.routers||[]).filter((r:any)=>r.is_active).length})</strong>
        <span style={{fontSize:11,color:"#78869d"}}>প্রতিটি Router-এর আলাদা ID ও Token</span>
      </div>
      {(ingestData?.routers||[]).length > 0 ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:8,marginTop:10}}>
        {(ingestData?.routers||[]).filter((r:any)=>r.is_active).map((r:any)=>{
          const seen = r.last_seen_at ? Date.parse(r.last_seen_at + (String(r.last_seen_at).endsWith("Z") ? "" : "Z")) : NaN;
          const fresh = Number.isFinite(seen) && Date.now() - seen <= 180000;
          return <div key={r.id} style={{border:"1px solid #e5eaf2",borderRadius:9,padding:10,background:"#fbfdff"}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center"}}>
              <strong style={{fontSize:12}}>{r.name} <span style={{fontWeight:500,color:"#8792a6"}}>#{r.id}</span></strong>
              <span style={{fontSize:10,fontWeight:700,color:fresh?"#15966b":"#b7791f"}}>{fresh?"HEARTBEAT OK":r.last_seen_at?"STALE":"WAITING"}</span>
            </div>
            <div style={{fontSize:11,color:"#78869d",marginTop:5}}>{r.last_seen_at ? "Last heartbeat: "+new Date(seen).toLocaleString() : "এখনো কোনো heartbeat পাওয়া যায়নি"}</div>
             <button type="button" disabled={ingestRouter===String(r.id)} onClick={()=>selectIngestRouter(String(r.id))} style={{fontSize:11,marginTop:8,border:"1px solid #cbd5e1",borderRadius:6,padding:"6px 9px",background:"#fff",fontWeight:700,color:"#155e75",opacity:ingestRouter===String(r.id)?0.7:1}}>{ingestRouter===String(r.id)?"Selected — Script below":"Select Router · View Script (No Token Rotation)"}</button>
          </div>;
        })}
      </div> : null}
      <div style={{marginTop:12}}><strong style={{fontSize:13}}>এই Router কোন Device-এর status পাঠাবে?</strong>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:6,marginTop:8,maxHeight:190,overflowY:"auto"}}>
          {(ingestData?.devices||[]).map((d:any)=><label key={d.id} style={{fontSize:12,display:"flex",gap:7,alignItems:"center",padding:7,border:"1px solid #e5eaf2",borderRadius:8}}>
            <input type="checkbox" checked={ingestDevices.includes(d.id)} onChange={e=>setIngestDevices(old=>e.target.checked?[...old,d.id]:old.filter(x=>x!==d.id))}/>
            <span>{d.name} <small style={{color:"#8792a6"}}>({d.type}{d.ip_address?" · "+d.ip_address:""})</small></span>
          </label>)}
          {!ingestData?.devices?.length ? <span style={{fontSize:12,color:"#8792a6"}}>কোনো Network Device নিবন্ধিত নেই।</span> : null}
        </div>
      </div>
      <button disabled={ingestBusy||!ingestRouter} onClick={issueIngestToken} style={{marginTop:12,padding:"10px 14px",border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:650,opacity:(ingestBusy||!ingestRouter)?0.55:1}}>{ingestBusy?"Token তৈরি হচ্ছে…":"Generate / Rotate Router Token"}</button>
      {ingestMessage ? <p role="status" style={{fontSize:12,color:ingestToken?"#15803d":"#b45309"}}>{ingestMessage}</p> : null}
      {ingestToken ? <div style={{marginTop:8,padding:10,border:"1px solid #f0d28a",borderRadius:8,background:"#fffbeb"}}>
        <strong style={{fontSize:12}}>{t("One-time Router Token")}</strong>
        <div style={{display:"flex",alignItems:"center",gap:8,marginTop:7}}>
          <code style={{display:"block",flex:1,minWidth:0,overflowWrap:"anywhere",fontSize:11,margin:0}}>{showIngestToken ? ingestToken : "•".repeat(Math.min(ingestToken.length, 32))}</code>
          <button type="button" onClick={()=>setShowIngestToken(value=>!value)} aria-label={showIngestToken ? "Hide router token" : "Show router token"} title={showIngestToken ? "Hide token" : "Show token"} style={{flexShrink:0,width:38,height:34,border:"1px solid #d6b96d",borderRadius:7,background:"#fff",cursor:"pointer",fontSize:17}}>{showIngestToken ? "🙈" : "👁️"}</button>
        </div>
        <button onClick={()=>navigator.clipboard.writeText(ingestToken)} style={{marginTop:8,padding:"7px 10px",border:"1px solid #d6b96d",borderRadius:7,background:"#fff"}}>{t("Copy Token")}</button>
      </div> : null}
      <p style={{fontSize:11,color:"#8792a6",marginBottom:0}}>Token D1-তে plaintext হিসেবে রাখা হয় না। Token rotate করলে আগের token সঙ্গে সঙ্গে অকার্যকর হবে।</p>
      {ingestRouter ? <div style={{marginTop:14,padding:12,border:"1px solid #dce5ef",borderRadius:9,background:"#f8fafc"}}>
        <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap",justifyContent:"space-between"}}>
          <strong style={{fontSize:13}}>RouterOS HTTPS Push Script {ingestToken?"(New Token)":"(Reuse Existing Token — No Rotation)"}</strong>
          <select aria-label="RouterOS version" value={ingestRosVersion} onChange={e=>setIngestRosVersion(e.target.value as "6"|"7")} style={{padding:8,border:"1px solid #dce4ef",borderRadius:7,background:"#fff"}}>
            <option value="7">RouterOS v7</option><option value="6">RouterOS v6</option>
          </select>
        </div>
        <p style={{fontSize:11,color:"#64748b"}}>এই Script Router identity/model, RouterOS version, uptime, CPU/RAM, Google/Facebook/YouTube/WhatsApp/IMO/Cloudflare ICMP probe এবং interface UP/DOWN পাঠায়। Gateway IP, Source IP এবং Destination IP পাঠানোর কোডও আছে। ERP Deploy করলে বর্তমানে চলা Router Script নিজে বদলায় না। Router clock Bangladesh local time (+06:00) ও NTP synchronized রাখুন। Token-সহ Script শুধু trusted RouterOS admin-কে দিন।</p>
        {!ingestToken?<div role="note" style={{padding:10,background:"#fff7ed",border:"1px solid #fed7aa",borderRadius:8,fontSize:12,color:"#7c2d12",marginBottom:9}}><strong>Working Router — Token Rotate করবেন না।</strong> নিচের কোডে <code>REUSE_EXISTING_TOKEN_FROM_ROUTER_SCRIPT</code> placeholder রয়েছে। আপনার চলমান MikroTik Script-এর নিরাপদ backup নিন, তারপর Router-এ থাকা বর্তমান token-টি শুধু স্থানীয়ভাবে ওই placeholder-এ বসান। Token কোনো ChatGPT/Support chat-এ পাঠাবেন না। একই Script-এর source update করার আগে বর্তমান একক ৩০ সেকেন্ড Scheduler, Script name ও policy যাচাই করুন; নতুন Script/Scheduler যোগ করবেন না।</div>:null}
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:320,overflowY:"auto",padding:10,background:"#0f172a",color:"#e2e8f0",borderRadius:8,fontSize:11}}>{ingestScript}</pre>
        <button onClick={()=>navigator.clipboard.writeText(ingestScript)} style={{padding:"8px 12px",border:"1px solid #cbd5e1",borderRadius:7,background:"#fff",fontWeight:650}}>{ingestToken?"Copy RouterOS Script":"Copy Script Template (Token Placeholder)"}</button>
        <p style={{fontSize:11,color:"#9a6700",marginBottom:0}}>চলমান Router-এর ৩০ সেকেন্ডের Scheduler অপরিবর্তিত রাখুন; দ্বিতীয় Scheduler তৈরি করবেন না। RouterOS-এ নতুন কোড নিজে install হয় না। একমাত্র বিদ্যমান Script-এর backup রেখে token/endpoint অপরিবর্তিত অবস্থায় update ও manual test করতে হবে। Script run হওয়ার পর Packet Loss History-র Live Evidence-এ নতুন Gateway IP, Source IP এবং Destination IP দেখুন। Certificate validation বন্ধ করবেন না। Ping ফল ICMP reachability—অ্যাপ/সার্ভিস ১০০% সচল থাকার নিশ্চয়তা নয়।</p>
      </div> : null}
    </section>

    <section id="mikrotik-operations" style={{ ...card, marginTop: 16, scrollMarginTop: 18 }}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>MikroTik Live Telemetry & Link Status</h2><p style={{fontSize:12,color:"#78869d",margin:0}}>CGNAT HTTPS push · প্রতি ৩০ সেকেন্ডে refresh</p></div>
        <span style={{fontSize:11,color:"#64748b"}}>{(ingestData?.telemetry||[]).length} router snapshot</span>
      </div>
      {(ingestData?.telemetry||[]).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:9,marginTop:12}}>
        {(ingestData?.telemetry||[]).map((r:any)=><div key={r.router_id} style={{border:"1px solid #e5eaf2",borderRadius:10,padding:11,background:"#fbfdff"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8}}><strong style={{fontSize:13}}>{r.identity||r.router_name}</strong><span style={{fontSize:10,color:"#15966b",fontWeight:700}}>LIVE DATA</span></div>
          <div style={{fontSize:11,color:"#64748b",marginTop:5}}>{r.board_name||"Model pending"} · RouterOS {r.routeros_version||"—"}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,marginTop:8,fontSize:11}}>
            <span>CPU: <b>{r.cpu_load}%</b></span><span>Uptime: <b>{r.uptime||"—"}</b></span>
            <span>Free RAM: <b>{r.free_memory!=null?Math.round(Number(r.free_memory)/1048576)+" MB":"—"}</b></span>
            <span>Total RAM: <b>{r.total_memory!=null?Math.round(Number(r.total_memory)/1048576)+" MB":"—"}</b></span>
          </div>
          <div style={{fontSize:10,color:"#94a3b8",marginTop:7}}>Updated: {r.received_at?new Date(r.received_at.replace(" ","T")+"Z").toLocaleString():"—"}</div>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6",marginTop:10}}>এখনো Router telemetry আসেনি। Generated Script RouterOS-এ চালানোর পর এখানে live তথ্য দেখা যাবে; demo data দেখানো হচ্ছে না।</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>MikroTik থেকে Internet Target Ping</h3>
      {(monitoring?.targets||[]).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:7}}>
        {(monitoring.targets||[]).map((p:any,i:number)=><div key={p.source_router_id+"-"+p.address+"-"+i} style={{border:"1px solid #e5eaf2",borderRadius:8,padding:9}}>
          <div style={{fontSize:12,fontWeight:700}}>{p.name}</div>
          <div style={{fontSize:11,fontWeight:700,color:p.online?"#15966b":"#dc5656",marginTop:4}}>{p.online?"ONLINE":"OFFLINE"}</div>
          <div style={{fontSize:10,color:"#64748b"}}>{p.latency_ms!=null?Number(p.latency_ms).toFixed(1)+" ms":"Latency unavailable"} · loss {p.packet_loss!=null?Number(p.packet_loss).toFixed(0)+"%":"—"}</div>
          <div style={{fontSize:10,color:"#94a3b8"}}>{p.source_router||"API-SSL Router"} · {p.address||"Address unavailable"}</div>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>{monitorError||"API-SSL Live Ping data এখনো পাওয়া যায়নি। Router monitoring সংযোগ যাচাই করুন; পুরোনো HTTPS telemetry sample-কে Live Ping হিসেবে দেখানো হবে না।"}</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>Ping Source IP / Gateway Verification</h3>
       <p style={{fontSize:11,color:"#64748b",margin:"0 0 8px"}}>Read-only evidence from the most recently received ping sample for each router (latest 100 stored history records). VERIFIED means a sample received within 3 minutes contains actual Gateway IP, Source IP and Destination IP. ERP code deployment does not update an installed MikroTik script. Missing values are never guessed.</p>
       {latestRouterPingEvidence.length ? <div style={{overflowX:"auto",border:"1px solid #e5eaf2",borderRadius:9}}>
         <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:850}}>
           <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Router","Evidence","Source IP","Destination IP","Gateway","ERP Received (UTC)","Event ID"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2"}}>{h}</th>)}</tr></thead>
           <tbody>{latestRouterPingEvidence.map(({sample,fresh,sourceRecorded,gatewayRecorded,destinationRecorded,verified})=><tr key={"proof-"+sample.router_id}>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.router_name||"Router #"+sample.router_id}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700,color:verified?"#15803d":"#b45309"}}>{verified?"VERIFIED":fresh?(sourceRecorded||gatewayRecorded||destinationRecorded?"PARTIAL METADATA":"METADATA MISSING"):"STALE SAMPLE"}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.source_ip||"Not recorded"}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.destination_ip||sample.target_address||"Not recorded"}</td>
             
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.gateway_ip||"Not recorded"}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.received_at||"—"}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontFamily:"monospace",wordBreak:"break-all"}}>{sample.event_id||"—"}</td>
           </tr>)}</tbody>
         </table>
       </div> : <p style={{fontSize:12,color:"#8792a6"}}>No stored ping sample is visible. The installed MikroTik script and authenticated ingestion need verification; no router data is fabricated.</p>}
       <h3 style={{fontSize:14,margin:"16px 0 8px"}}>Packet Loss Events (1% or higher)</h3>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,margin:"10px 0"}}>
        {Object.values((ingestData?.pingHistory||[]).filter((p:any)=>Number.isFinite(Number(p.packet_loss))&&Number(p.packet_loss)>=1).reduce((acc:any,p:any)=>{
          const key=String(p.target_label||p.target_key||"Unknown");
          if(!acc[key])acc[key]={name:key,count:0,total:0,max:0,latest:""};
          acc[key].count++;acc[key].total+=Number(p.packet_loss);acc[key].max=Math.max(acc[key].max,Number(p.packet_loss));
          if(String(p.source_timestamp||"")>acc[key].latest)acc[key].latest=String(p.source_timestamp||"");
          return acc;
        },{})).map((s:any)=><div key={s.name} style={{border:"1px solid #e5eaf2",borderRadius:8,padding:10}}>
          <b style={{fontSize:12}}>{s.name}</b>
          <div style={{fontSize:11,marginTop:4}}>Events: {s.count} · Max: {s.max.toFixed(1)}% · Avg: {(s.total/s.count).toFixed(1)}%</div>
          <div style={{fontSize:10,color:"#64748b"}}>Latest: {s.latest||"Unknown"}</div>
        </div>)}
      </div>

      <p style={{fontSize:11,color:"#64748b",margin:"0 0 8px"}}>Showing matching records from the latest telemetry batch only. This is not yet the lifetime report. Source IP, hop path and hop-specific loss require separately verified router measurements; missing values are not inferred. PDF verification is not yet available.</p>
      {(ingestData?.pingHistory||[]).filter((p:any)=>Number.isFinite(Number(p.packet_loss))&&Number(p.packet_loss)>=1).length ? <div style={{overflowX:"auto",border:"1px solid #e5eaf2",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:900}}>
          <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Router","Target / Destination IP","Loss","Source IP","Gateway IP","Event Time","Received Time","Event ID"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2"}}>{h}</th>)}</tr></thead>
          <tbody>{(ingestData?.pingHistory||[]).filter((p:any)=>Number.isFinite(Number(p.packet_loss))&&Number(p.packet_loss)>=1).map((p:any)=><tr key={"loss-"+p.router_id+"-"+p.event_id}>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.router_name||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.target_label||p.target_key||"—"}<div style={{color:"#64748b"}}>{p.target_address||"Unknown"}</div></td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700,color:Number(p.packet_loss)>=50?"#b91c1c":"#b45309"}}>{Number(p.packet_loss).toFixed(1)}%</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.source_ip||"Not recorded"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.gateway_ip||"Not recorded"}</td>
            
            
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.source_timestamp||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.received_at||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontFamily:"monospace",wordBreak:"break-all"}}>{p.event_id||"—"}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>Latest loaded samples contain no packet loss events of 1% or higher.</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>Ping Telemetry Sample History / Raw Data</h3>
      <p style={{fontSize:11,color:"#64748b",margin:"0 0 8px"}}>প্রতিটি রেকর্ডের Router, Router source time, ERP received time এবং unique Event ID যাচাই করুন। LEGACY FIXED-IP চিহ্নিত রেকর্ড পুরোনো স্থির IP পরীক্ষার ফল; এগুলো সংরক্ষিত থাকবে, কিন্তু বর্তমান DNS-resolved live target-এর ফল হিসেবে ধরবেন না। Raw payload-এ Bearer token রাখা হয় না।</p>
      {(ingestData?.pingHistory||[]).length ? <div style={{overflowX:"auto",border:"1px solid #e5eaf2",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:900}}>
          <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Router Name","Target","Result","Latency","Source Timestamp","Received Time","Event ID","Raw Data"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead>
          <tbody>{(ingestData.pingHistory||[]).map((p:any)=><tr key={p.router_id+"-"+p.event_id}>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700}}>{p.router_name}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.target_label}{["8.8.8.8","157.240.1.35","142.250.72.14","1.1.1.1"].includes(String(p.target_address||"")) ? <div style={{display:"inline-block",marginLeft:5,padding:"2px 5px",borderRadius:5,background:"#fff4df",color:"#9a6700",fontSize:9,fontWeight:700}}>LEGACY FIXED-IP</div> : null}<div style={{color:"#94a3b8"}}>{p.target_address||"—"}</div></td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",color:p.status==="online"?"#15966b":"#dc5656",fontWeight:700}}>{String(p.status||"").toUpperCase()}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.latency_ms==null?"—":Number(p.latency_ms).toFixed(2)+" ms"} · {p.packet_loss==null?"—":Number(p.packet_loss).toFixed(0)+"% loss"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.source_timestamp||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.received_at||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontFamily:"monospace",maxWidth:150,wordBreak:"break-all"}}>{p.event_id}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}><details><summary style={{cursor:"pointer",color:"#087eae",fontWeight:700}}>View JSON</summary><pre style={{whiteSpace:"pre-wrap",wordBreak:"break-word",maxWidth:360,fontSize:10,background:"#f6f9fc",padding:8,borderRadius:6}}>{p.raw_payload||"Raw payload not captured for this older sample."}</pre></details></td>
          </tr>)}</tbody>
        </table>
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>এখনো Ping History নেই। নতুন telemetry event আসার পর এখানে sample ও raw JSON দেখা যাবে। পুরোনো sample-এর raw payload থাকবে না।</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>Interface UP / DOWN</h3>
      {(ingestData?.linkStates||[]).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:7}}>
        {(ingestData?.linkStates||[]).map((l:any)=><div key={l.router_id+"-"+l.interface_name} style={{border:"1px solid #e5eaf2",borderRadius:8,padding:9}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:6}}><b style={{fontSize:12}}>{l.interface_name}</b><b style={{fontSize:11,color:l.status==="up"?"#15966b":"#dc5656"}}>{l.status.toUpperCase()}</b></div>
          <div style={{fontSize:10,color:"#64748b"}}>{l.router_name} · {l.link_type}</div>
          <div style={{fontSize:10,color:"#94a3b8"}}>Changed: {l.last_changed_at}</div>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>এখনো interface status পাওয়া যায়নি।</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>Recent Link Events</h3>
      {(ingestData?.linkEvents||[]).length ? <div style={{display:"grid",gap:5}}>
        {(ingestData?.linkEvents||[]).slice(0,12).map((e:any)=><div key={e.id} style={{display:"flex",justifyContent:"space-between",gap:8,borderBottom:"1px solid #eef2f7",padding:"6px 0",fontSize:11}}>
          <span><b>{e.router_name}</b> · {e.interface_name} · {e.link_type}</span><b style={{color:e.status==="up"?"#15966b":"#dc5656"}}>{e.status.toUpperCase()}</b>
          <span style={{color:"#94a3b8"}}>{e.source_timestamp}</span>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>কোনো link event নেই।</p>}
      <p style={{fontSize:10,color:"#94a3b8",marginBottom:0}}>Default route থেকে WAN interface এবং gateway reachability আলাদাভাবে ট্র্যাক হয়; অন্যান্য interface-এর running state-ও দেখা যায়।</p>
    </section>

    <section style={{ ...card, marginTop: 16 }}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>Router Port Status & Live Traffic</h2><p style={{fontSize:12,color:"#78869d",margin:0}}>Existing API-SSL connection · read-only polling · 60s refresh</p></div>
        <span style={{fontSize:11,color:interfaceLoading?"#b7791f":interfaceData?.polled_at||latestAggregateTraffic?"#15966b":"#8792a6",fontWeight:700}}>{interfaceLoading?"POLLING…":interfaceData?.polled_at?"LIVE API":latestAggregateTraffic?"HTTPS TELEMETRY":"NOT CONNECTED"}</span>
      </div>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginTop:10}}>
        <label style={{fontSize:12,fontWeight:650}}>Router
          <select value={interfaceRouter} onChange={e=>{setInterfaceRouter(e.target.value);setInterfaceData(null);}} style={{display:"block",minWidth:220,padding:9,marginTop:4,border:"1px solid #dce4ef",borderRadius:8,background:"#fff"}}>
            <option value="">Select connected MikroTik</option>
            {(ingestData?.erpRouters||[]).filter((r:any)=>Number(r.is_active)===1).map((r:any)=><option key={r.id} value={r.id}>{r.name} · {r.host}:{r.port}</option>)}
          </select>
        </label>
        <button onClick={()=>{setInterfaceData(null);setInterfaceError("");setInterfaceRefresh(v=>v+1);}} disabled={!interfaceRouter||interfaceLoading} style={{marginTop:17,padding:"9px 12px",border:"1px solid #dce4ef",borderRadius:8,background:"#fff"}}>↻ Refresh</button>
      </div>
      {interfaceError?<p role="status" style={{fontSize:12,color:"#b45309",marginTop:10}}>{interfaceError}. API-SSL reachability এবং read-only interface permission যাচাই করুন।</p>:null}
      {!interfaceData?.interfaces?.length && latestAggregateTraffic ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,marginTop:12}}>
        <div style={{background:"#f0fdfa",border:"1px solid #ccebe4",borderRadius:9,padding:11}}><div style={{fontSize:11,color:"#64748b"}}>Aggregate RX</div><strong style={{fontSize:19,color:"#087f83"}}>{formatAggregateRate(Number(latestAggregateTraffic.rx_bps))}</strong></div>
        <div style={{background:"#f5f3ff",border:"1px solid #e5ddff",borderRadius:9,padding:11}}><div style={{fontSize:11,color:"#64748b"}}>Aggregate TX</div><strong style={{fontSize:19,color:"#6d28d9"}}>{formatAggregateRate(Number(latestAggregateTraffic.tx_bps))}</strong></div>
        <div style={{background:"#f8fafc",border:"1px solid #e5eaf2",borderRadius:9,padding:11}}><div style={{fontSize:11,color:"#64748b"}}>Telemetry Source</div><strong style={{fontSize:14}}>{latestAggregateTraffic.router_name}</strong><div style={{fontSize:10,color:"#94a3b8"}}>{latestAggregateTraffic.source_timestamp}</div></div>
      </div> : null}

      {interfaceData?.interfaces?.length?<div style={{overflowX:"auto",marginTop:12,border:"1px solid #e5eaf2",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:720}}>
          <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Port / Interface","Type","Status","RX","TX","RX pps","TX pps","Last Link Up"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead>
          <tbody>{interfaceData.interfaces.map((p:any)=><tr key={p.name}>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700}}>{p.name}<div style={{fontSize:9,color:"#94a3b8",fontWeight:400}}>{p.mac_address||""}</div></td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.type}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700,color:p.status==="up"?"#15966b":p.status==="disabled"?"#8792a6":"#dc5656"}}>{p.status.toUpperCase()}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.rx_bps==null?"—":formatAggregateRate(Number(p.rx_bps))}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.tx_bps==null?"—":formatAggregateRate(Number(p.tx_bps))}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.rx_pps==null?"—":Number(p.rx_pps).toFixed(0)}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.tx_pps==null?"—":Number(p.tx_pps).toFixed(0)}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.last_link_up||"—"}</td>
          </tr>)}</tbody>
        </table>
      </div>:interfaceRouter&&!interfaceLoading&&!interfaceError?<p style={{fontSize:12,color:"#8792a6",marginTop:10}}>এই Router থেকে এখনো interface data পাওয়া যায়নি।</p>:!interfaceRouter?<p style={{fontSize:12,color:"#8792a6",marginTop:10}}>Port-by-port traffic ও API-SSL interface details-এর জন্য Router-টি আগে ERP-এর MikroTik Servers inventory-তে API-SSL credentials সহ registered থাকতে হবে। ততক্ষণ বিদ্যমান HTTPS telemetry থেকে aggregate RX/TX উপরে দেখানো হবে। কোনো Router configuration পরিবর্তন করা হবে না।</p>:null}      <p style={{fontSize:10,color:"#94a3b8",marginBottom:0}}>এটি read-only RouterOS API polling। কোনো configuration, port enable/disable, routing বা firewall command চালানো হয় না।</p>
    </section>

    <section style={{ ...card, marginTop: 16 }}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>{t("Router-originated Live Ping")}</h2><p style={{fontSize:12,color:"#78869d",margin:0}}>ICMP probe runs from your connected MikroTik router · refreshes every 30 seconds</p></div>
        <span style={{fontSize:11,fontWeight:700,color:monitoring?.mode==="live"?"#15966b":"#8792a6"}}>{monitoring?.mode==="live"?"● LIVE ROUTER PROBES":"● NOT CONNECTED"}</span>
      </div>
      {monitorError ? <p role="alert" style={{color:"#c24141",fontSize:13}}>{monitorError}</p> : null}
      {monitoring?.mode==="unconfigured" ? <p style={{fontSize:13,color:"#64748b",marginBottom:0}}>এই Router থেকে HTTPS Ping Telemetry sample এখনো পাওয়া যায়নি। Router heartbeat সচল থাকলেও ping sample না এলে এখানে কোনো demo result দেখানো হবে না।</p> : null}
      {monitoring?.mode==="live" ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:10,marginTop:14}}>
        {(monitoring.targets||[]).map((p:any,i:number)=><div key={p.source_router_id+"-"+p.address+"-"+i} style={{border:"1px solid #e5eaf2",borderRadius:11,padding:12,background:"#fbfdff"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8}}><strong style={{fontSize:13}}>{p.name}</strong><span style={{fontSize:11,fontWeight:700,color:p.online?"#15966b":"#dc5656"}}>{p.online?"ONLINE":"OFFLINE"}</span></div>
          <div style={{fontSize:11,color:"#78869d",marginTop:4}}>{p.address} · via {p.source_router}</div>
          <div style={{display:"flex",gap:12,flexWrap:"wrap",fontSize:12,marginTop:10}}><span><b>{p.latency_ms==null?"—":p.latency_ms+" ms"}</b> latency</span><span><b>{p.packet_loss==null?"—":p.packet_loss+"%"}</b> loss</span></div>
        </div>)}
      </div> : null}
      {monitoring?.checked_at ? <p style={{fontSize:10,color:"#8792a6",margin:"12px 0 0"}}>Last checked: {new Date(monitoring.checked_at).toLocaleString()}</p> : null}
    </section>
    </> : null}

    {!isMikroTikView ? <>
    <div className="nt-grid">
      {[
        { l: "Registered OLT", v: data?.stats.total_olts ?? "—" },
        { l: "PON Ports", v: data?.stats.total_pon_ports ?? "—" },
        { l: "Splitters", v: data?.stats.total_splitters ?? "—" },
        { l: "Mapped Customers", v: data?.stats.total_customers ?? "—" }
      ].map((x) => <div className="nt-stat" key={x.l}><div style={{ fontSize: 12, color: "#78869d" }}>{x.l}</div><strong style={{ fontSize: 25 }}>{x.v}</strong></div>)}
    </div>

    <section style={card}>
      <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>{t("Logical Network Flow")}</h2>
      <div className="nt-flow">
        {["Internet / Upstream", "Core MikroTik", "OLT", "PON", "Splitter", "ONU", "Customer"].map((x, i) => (
          <span key={x} style={{ display: "contents" }}>
            <div className="nt-node"><strong>{x}</strong><div style={{ fontSize: 10, color: "#8792a6", marginTop: 5 }}>{["Provider link", "Router / PPPoE", "Optical line", "PON port", "Fiber distribution", "Optical terminal", "Subscriber"][i]}</div></div>
            {i < 6 && <span className="nt-arrow">→</span>}
          </span>
        ))}
      </div>
      <p style={{ fontSize: 11, color: "#8792a6", margin: "0 0 4px" }}>Logical layout; actual device/link status is shown only when recorded by a connected monitoring source.</p>
    </section>

    <section id="olt-topology-details" style={{ marginTop: 16, scrollMarginTop: 18 }}>
      <h2 style={{ fontSize: 17 }}>{t("Registered OLT Topology")}</h2>
      {loading ? <p>{t("Network data loading...")}</p> : error ? <p style={{ color: "#c24141" }}>{error}</p>
        : !data?.topology.length ? <div style={card}><strong>এখনো কোনো OLT নিবন্ধিত নেই</strong><p style={{ color: "#78869d", fontSize: 13 }}>OLT যোগ করলে তার PON port, splitter এবং customer mapping এখানে দেখা যাবে। বাস্তব ডিভাইস সংযোগ ছাড়া live status দেখানো হবে না।</p></div>
        : data.topology.map((olt) => <article className="nt-olt" key={olt.id}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div><strong>{olt.name}</strong><div style={{ fontSize: 12, color: "#78869d", marginTop: 4 }}>{[olt.brand, olt.model, olt.ip_address].filter(Boolean).join(" · ") || "Device details not configured"}</div></div>
            <span style={{ fontSize: 12, color: statusColor(olt.status), fontWeight: 700 }}><i className="nt-dot" style={{ background: statusColor(olt.status), marginRight: 6 }} />{olt.status || "Unknown"}</span>
          </div>
          {olt.pons?.length ? olt.pons.map((pon) => <div className="nt-pon" key={pon.id}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <strong>{pon.pon_name || "PON " + pon.pon_number}</strong><span style={{ fontSize: 12, color: "#78869d" }}>{pon.total_customers || 0} mapped customers</span>
            </div>
            {pon.splitters?.length ? pon.splitters.map((splitter) => <div className="nt-splitter" key={splitter.id}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <strong>{splitter.name}</strong><span style={{ fontSize: 12, color: "#78869d" }}>{splitter.split_ratio} · {splitter.connected_customers}/{splitter.output_count} outputs connected</span>
              </div>
              {splitter.outputs?.length ? <div>{splitter.outputs.map((output) => (
                <span className="nt-customer" key={output.id}>
                  <i className="nt-dot" style={{ background: statusColor(output.status || output.ont_status) }} />
                  Port {output.output_port_number}: {output.customer_name || "Customer"}
                  {output.ont_serial ? " · " + output.ont_serial : ""}
                  {" · " + (output.status || output.ont_status || "Unknown")}
                </span>
              ))}</div> : <p style={{ fontSize: 12, color: "#8792a6", margin: "7px 0 0" }}>{t("No customer mapped to splitter outputs.")}</p>}
            </div>) : null}
            {pon.direct_customers?.length ? <div style={{ marginTop: 8 }}><div style={{ fontSize: 12, color: "#78869d" }}>{t("Direct PON mappings")}</div>{pon.direct_customers.map((c) => customerPill(c, "direct-" + c.id))}</div> : null}
            {!pon.splitters?.length && !pon.direct_customers?.length ? <p style={{ fontSize: 12, color: "#8792a6", margin: "8px 0 0" }}>এই PON-এ কোনো splitter বা customer mapping নেই।</p> : null}
          </div>) : <p style={{ fontSize: 12, color: "#8792a6" }}>PON port এখনো যোগ করা হয়নি।</p>}
        </article>)}
    </section>
    </> : null}
  </div>;
}