export function buildMikrotikTelemetrySource(
  endpoint: string,
  token: string,
  ingestRosVersion: "7" | "6"
): string {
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
  ':if ([:len [/system script job find where script="jos-erp-telemetry-heartbeat"]] > 1) do={ :return }',
  `:local endpoint "${endpoint}"`,
  `:local token "${token}"`,
  dateBlock,
  ':local eventBase ($isoDate . "-" . $t)',
  ':local hb ("{\\"event_id\\":\\"hb-" . $eventBase . "\\",\\"event_type\\":\\"heartbeat\\",\\"timestamp\\":\\"" . $stamp . "\\"}")',
  ...(ingestRosVersion === "7" ? [
    ':global josIpamPending',
    ':if ([:typeof $josIpamPending]="str" && [:len $josIpamPending]>0) do={ :set hb ([:pick $hb 0 ([:len $hb]-1)] . ",\\"ipam\\":" . $josIpamPending . "}") }'
  ] : []),
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$hb check-certificate=yes output=none',
  ...(ingestRosVersion === "7" ? [':set josIpamPending ""'] : []),
  ...(ingestRosVersion === "7" ? [
    ':local targetConfig [:toarray ""]',
    ':local collectDiscovery false',
    ':local collectPing false',
    ':local collectGraph false',
    ':local collectMonitoring false',
    ':do {',
    ':local targetResponse [/tool fetch url=($endpoint . "/ping-targets") mode=https http-method=get http-header-field=("Authorization: Bearer " . $token) check-certificate=yes output=user as-value]',
    ':set targetConfig [:deserialize from=json value=($targetResponse->"data") options=json.no-string-conversion]',
    ':local policy ($targetConfig->"collection")',
    ':set collectDiscovery (($policy->"discovery") = true)',
    ':set collectPing (($policy->"ping") = true)',
    ':set collectGraph (($policy->"graph") = true)',
    ':set collectMonitoring (($policy->"monitoring") = true)',
    '} on-error={ :log warning "ERP collection settings unavailable" }'
  ] : [':local collectPing true', ':local collectMonitoring true']),
  ':if ($collectMonitoring) do={',
  ':local identity [:pick [/system identity get name] 0 64]',
  ':local board "unknown"',
  ':do { :set board [/system routerboard get model] } on-error={}',
  ':local version [/system resource get version]',
  ':local uptime [/system resource get uptime]',
  ':local cpu [/system resource get cpu-load]',
  ':local free [/system resource get free-memory]',
  ':local total [/system resource get total-memory]',
  ':local meta ("{\\"event_id\\":\\"meta-" . $eventBase . "\\",\\"event_type\\":\\"router_snapshot\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"identity\\":\\"" . $identity . "\\",\\"board_name\\":\\"" . $board . "\\",\\"routeros_version\\":\\"" . $version . "\\",\\"uptime\\":\\"" . $uptime . "\\",\\"cpu_load\\":" . $cpu . ",\\"free_memory\\":" . $free . ",\\"total_memory\\":" . $total . "}")',
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$meta check-certificate=yes output=none',
  '}'
];
// Resolve the active default route once so every ping sample carries the actual egress metadata.
// Prefer the route's configured preferred source; otherwise use an address assigned to its WAN interface.
lines.push(
  ':if ($collectPing || $collectMonitoring) do={',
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
lines.push(':if ($collectPing) do={');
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
    `/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$pg${n} check-certificate=yes output=none`,
    `}`,
  );
});
lines.push(
  '}',
  ':if ($collectMonitoring) do={',
  ':local wanState "down"',
  ':local wanIds [/interface find name=$wanIf]',
  ':if ([:len $wanIds] > 0) do={ :if ([/interface get [:pick $wanIds 0] running] = true) do={ :set wanState "up" } }',
  ':if ($wanIf != "") do={',
  ':local wanEvent ("{\\"event_id\\":\\"wan-" . $eventBase . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"" . $wanIf . "\\",\\"link_type\\":\\"wan\\",\\"status\\":\\"" . $wanState . "\\"}")',
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$wanEvent check-certificate=yes output=none',
  '}',
  '}',
  ':if ($collectPing) do={',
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
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$gwPing check-certificate=yes output=none',
  ':if ($collectMonitoring) do={',
  ':local gwEvent ("{\\"event_id\\":\\"gw-" . $eventBase . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"default-gateway\\",\\"link_type\\":\\"gateway\\",\\"status\\":\\"" . $gwState . "\\"}")',
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$gwEvent check-certificate=yes output=none',
  '}'
);
lines.push('}'); // End the gateway block; custom pings use the same route metadata.
// Dynamic custom targets are polled only by the updated RouterOS v7 script.
// Reuse the policy response so a single authenticated read serves all collectors.
if (ingestRosVersion === "7") {
  lines.push(String.raw`:do {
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
/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$event check-certificate=yes output=none
   }
  }
 }
} on-error={}`);
}

lines.push('}', '}'); // Ping collection and route metadata.
lines.push(
  ':if ($collectMonitoring) do={',
  ':local ifIndex 0',
  ':foreach iface in=[/interface find] do={',
  ':set ifIndex ($ifIndex + 1)',
  ':if ($ifIndex <= 50) do={',
  ':local ifName [/interface get $iface name]',
  ':local ifRunning [/interface get $iface running]',
  ':local ifState "down"',
  ':if ($ifRunning = true) do={ :set ifState "up" }',
  ':local ifPayload ("{\\"event_id\\":\\"if-" . $eventBase . "-" . $ifIndex . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"" . $ifName . "\\",\\"link_type\\":\\"interface\\",\\"status\\":\\"" . $ifState . "\\"}")',
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$ifPayload check-certificate=yes output=none',
  '}',
  '}'
);
lines.push('}');

// RouterOS v7 aggregate traffic command is not supported on RouterOS v6.
if (ingestRosVersion === "7") {
// RouterOS v7: send router-wide aggregate RX/TX with the same authenticated telemetry token.
// This supplements heartbeat and is intentionally not presented as per-subscriber usage.
lines.push(
  ':if ($collectGraph) do={',
  ':global jupiterTrafficRx 0',
  ':global jupiterTrafficTx 0',
  '/interface monitor-traffic aggregate once do={ :global jupiterTrafficRx; :global jupiterTrafficTx; :set jupiterTrafficRx $"received-bits-per-second"; :set jupiterTrafficTx $"sent-bits-per-second" }',
  ':local trafficRx [:tonum $jupiterTrafficRx]',
  ':local trafficTx [:tonum $jupiterTrafficTx]',
  ':local trafficEvent ("{\\"event_id\\":\\"traffic-" . $eventBase . "\\",\\"event_type\\":\\"traffic_sample\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"aggregate\\",\\"rx_bps\\":" . $trafficRx . ",\\"tx_bps\\":" . $trafficTx . "}")',
  '/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$trafficEvent check-certificate=yes output=none'
);
lines.push('}');
}
  if(ingestRosVersion==="7" && /\/api\/network-ingest\/\d+$/.test(endpoint)){
    // Build one bounded sample for the NEXT normal heartbeat. Never probe a subscriber.
    lines.push(String.raw`:if ($collectDiscovery && (($targetConfig->"ipam") = true) && ([/system resource get cpu-load] < 70)) do={
 :onerror ipamError in={
  :global josIpamNext
  :local now [/system resource get uptime]
  :if (([:typeof $josIpamNext] != "time") || ($now >= $josIpamNext)) do={
   :set josIpamNext ($now + 1m)
   :global josIpamIds
   :global josIpamOffsets
   :if ([:typeof $josIpamIds] != "array") do={ :set josIpamIds [:toarray ""]; :set josIpamOffsets [:toarray ""] }
   :local selected [:toarray ""]
   :local pattern ""
   :foreach src in={"arp";"dhcp";"ppp"} do={
    :local ids ($josIpamIds->$src)
    :local offset ($josIpamOffsets->$src)
    :if (([:typeof $offset] != "num") || ($offset >= [:len $ids])) do={
     :if ($src="arp") do={ :set ids [/ip arp find where !invalid] }
     :if ($src="dhcp") do={ :set ids [/ip dhcp-server lease find where status="bound"] }
     :if ($src="ppp") do={ :set ids [/ppp active find where service="pppoe"] }
     :set ($josIpamIds->$src) $ids
     :set offset 0
    }
    :foreach rid in=[:pick $ids $offset ($offset+4)] do={
     :do {
      :local addr ""
      :if ($src="arp") do={ :set addr [/ip arp get $rid address] }
      :if ($src="dhcp") do={ :set addr [/ip dhcp-server lease get $rid active-address] }
      :if ($src="ppp") do={ :set addr [/ppp active get $rid address] }
      :local ip [:tostr $addr]
      :if (([:typeof [:toip $ip]]="ip") && ($ip!="0.0.0.0") && (($selected->$ip)!=true)) do={
       :set ($selected->$ip) true
       :local exact ""
       :for pos from=0 to=([:len $ip]-1) do={ :local ch [:pick $ip $pos ($pos+1)]; :if ($ch=".") do={ :set ch "[.]" }; :set exact ($exact . $ch) }
       :if ([:len $pattern]>0) do={ :set pattern ($pattern . "|") }
       :set pattern ($pattern . $exact)
      }
     } on-error={}
    }
    :set ($josIpamOffsets->$src) ($offset+4)
   }
   :if ([:len $pattern]>0) do={
    :local hosts ("^(" . $pattern . ")\$")
    :local targets ("^(" . $pattern . ")(/32)?\$")
    :local peers [:toarray ""]
    :local leases [:toarray ""]
    :local sessions [:toarray ""]
    :local queues [:toarray ""]
    :local rules [:toarray ""]
    :local nets [:toarray ""]
    :foreach a in=[/ip arp print as-value proplist=address,mac-address,interface,status where address~$hosts && !invalid] do={
     :local port [:tostr ($a->"interface")]
     :local vid 0
     :do { :set vid [/interface vlan get [find where name=$port] vlan-id] } on-error={}
     :set peers ($peers,{ip=[:tostr ($a->"address")];mac=[:tostr ($a->"mac-address")];iface=$port;vlan=$vid;state=[:tostr ($a->"status")]})
    }
    :foreach d in=[/ip dhcp-server lease print as-value proplist=active-address,active-mac-address,host-name,status where status="bound" && active-address~$hosts] do={
     :set leases ($leases,{ip=[:tostr ($d->"active-address")];mac=[:tostr ($d->"active-mac-address")];host=[:tostr ($d->"host-name")];status="bound"})
    }
    :foreach p in=[/ppp active print as-value proplist=name,address,caller-id where service="pppoe" && address~$hosts] do={
     :set sessions ($sessions,{ip=[:tostr ($p->"address")];user=[:tostr ($p->"name")];mac=[:tostr ($p->"caller-id")]})
    }
    :foreach net in=[/ip address print as-value proplist=address where !dynamic && !disabled && !invalid] do={
     :if ([:len $nets]<32) do={ :set nets ($nets,{cidr=[:tostr ($net->"address")]}) }
    }
    :foreach net in=[/ip dhcp-server network print as-value proplist=address] do={
     :if ([:len $nets]<64) do={ :set nets ($nets,{cidr=[:tostr ($net->"address")]}) }
    }
    :if ($collectGraph) do={ :do {
     :foreach q in=[/queue simple print as-value proplist=.id,target,dst,packet-marks where !disabled && !invalid && target~$targets] do={
      :local target [:tostr ($q->"target")]
      :local dst [:tostr ($q->"dst")]
      :if (($target~$targets) && (($dst="") || ($dst="0.0.0.0/0"))) do={
       :local end [:find $target "/"]; :if ([:typeof $end]!="num") do={ :set end [:len $target] }
       :local qid ($q->".id")
       :set queues ($queues,{ip=[:pick $target 0 $end];mark=[:tostr ($q->"packet-marks")];rate=[:tostr [/queue simple get $qid rate]];bytes=[:tostr [/queue simple get $qid bytes]]})
      }
     }
     :foreach rule in=[/ip firewall mangle print as-value proplist=.id,src-address,dst-address,new-packet-mark where !disabled && action="mark-packet" && (src-address~$targets || dst-address~$targets)] do={
      :local src [:tostr ($rule->"src-address")]; :local dst [:tostr ($rule->"dst-address")]
      :local host ""; :local dir ""
      :if (($src~$targets) && (($dst="") || ($dst="0.0.0.0/0"))) do={ :set host $src; :set dir "src" }
      :if (($dst~$targets) && (($src="") || ($src="0.0.0.0/0"))) do={ :set host $dst; :set dir "dst" }
      :if ($host!="") do={
       :local end [:find $host "/"]; :if ([:typeof $end]!="num") do={ :set end [:len $host] }
       :set rules ($rules,{ip=[:pick $host 0 $end];dir=$dir;mark=[:tostr ($rule->"new-packet-mark")];bytes=[:tostr [/ip firewall mangle get ($rule->".id") bytes]]})
      }
     }
    } on-error={ :set queues [:toarray ""]; :set rules [:toarray ""] } }
    :local packet {timestamp=$stamp;arp=$peers;ppp=$sessions;dhcp=$leases;queues=$queues;mangle=$rules;networks=$nets}
    :local encoded [:serialize to=json value=$packet options=json.no-string-conversion]
    :if ([:len $encoded]>7800) do={
     :set ($packet->"networks") [:toarray ""]
     :set encoded [:serialize to=json value=$packet options=json.no-string-conversion]
    }
    :if ([:len $encoded]>7800) do={
     :set ($packet->"mangle") [:toarray ""]
     :set ($packet->"queues") [:toarray ""]
     :set encoded [:serialize to=json value=$packet options=json.no-string-conversion]
    }
    :if ([:len $encoded]<=7800) do={ :set josIpamPending $encoded }
   }
  }
 } do={ :log warning "ERP IPAM sample skipped" }
}`);
  }
  return lines.join("\n");
}
