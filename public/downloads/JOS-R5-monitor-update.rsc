# JupiterBD JOS-R5 | IPAM and measured traffic | RouterOS 7.24
# Import on JOS-R5 to set PPPoE polling to 30s and monitoring to 60s.
# Restore with the same file: :global josR5Restore true; /import file-name=JOS-R5-monitor-update.rsc
# Original source bytes are retained in the installed monitor. No credential is exported.
{
 :if ([/system identity get name]!="JOS-R5") do={ :error "Wrong device: expected JOS-R5" }
 :if ([:pick [/system resource get version] 0 2]!="7.") do={ :error "RouterOS v7 required" }
 :local ids [/system script find where name="jos-erp-telemetry-heartbeat"]
 :if ([:len $ids]!=1) do={ :error "Expected one existing jos-erp-telemetry-heartbeat" }
 :local sid [:pick $ids 0]
 :local original [/system script get $sid source]
 :local startTag "\n# BEGIN JOS-R5-IPAM-RXTX-1\n"
 :local endTag "\n# END JOS-R5-IPAM-RXTX-1\n"
 :local digestTag "# Original SHA512 "
 :global josR5Restore
 :local restoring ($josR5Restore=true)
 :set josR5Restore false
 :local strip do={
  :local s $1
  :local p [:find $s $2]
  :while ([:typeof $p]="num") do={
   :local q [:find $s $3 ($p+[:len $2])]
   :if ([:typeof $q]!="num") do={ :error "Incomplete update marker" }
   :set s ([:pick $s 0 $p] . [:pick $s ($q+[:len $3]) [:len $s]])
   :set p [:find $s $2]
  }
  :return $s
 }
 :local insertAt do={
  :return ([:pick $1 0 $2] . $4 . $3 . $5 . [:pick $1 $2 [:len $1]])
 }
 :local findUnique do={
  :local p [:find $1 $2]
  :if ([:typeof $p]!="num") do={ :error "Expected telemetry template marker was not found" }
  :if ([:typeof [:find $1 $2 ($p+[:len $2]-1)]]="num") do={ :error "Ambiguous telemetry template" }
  :return $p
 }
 :local guardRegion do={
  :local s $1
  :local first $2
  :local after $3
  :local startTagLocal $4
  :local endTagLocal $5
  :return ([:pick $s 0 $first] . $startTagLocal . ":if (false) do={" . $endTagLocal . [:pick $s $first $after] . $startTagLocal . "}" . $endTagLocal . [:pick $s $after [:len $s]])
 }
 :local payload (":local josR5SharedReply\n" . \
   "{\n" . \
   " :global josIpamPending\n" . \
   " :set josIpamPending \"\"\n" . \
   " :local r5PolicyReply [:toarray \"\"]\n" . \
   " :local r5Discovery false\n" . \
   " :local r5Graph false\n" . \
   " :onerror policyErr in={\n" . \
   "  :local answer [/tool fetch url=(\$endpoint . \"/ping-targets\") http-method=get http-header-field=(\"Authorization: Bearer \" . \$token . \",User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)\") check-certificate=yes http-max-redirect-count=0 duration=5s output=user as-value]\n" . \
   "  :set r5PolicyReply [:deserialize from=json value=(\$answer->\"data\") options=json.no-string-conversion]\n" . \
   "  :set josR5SharedReply \$answer\n" . \
   "  :local flags (\$r5PolicyReply->\"collection\")\n" . \
   "  :set r5Discovery ((\$flags->\"discovery\")=true)\n" . \
   "  :set r5Graph ((\$flags->\"graph\")=true)\n" . \
   " } do={ :log warning \"JOS-R5: IP/traffic collection policy unavailable\" }\n" . \
   ":if (\$r5Discovery && ((\$r5PolicyReply->\"ipam\") = true) && ([/system resource get cpu-load] < 70)) do={\n" . \
   " :onerror ipamError in={\n" . \
   "  :global josIpamNext\n" . \
   "  :local now [/system resource get uptime]\n" . \
   "  :if (([:typeof \$josIpamNext] != \"time\") || (\$now >= \$josIpamNext)) do={\n" . \
   "   :set josIpamNext (\$now + 1m)\n" . \
   "   :global josIpamIds\n" . \
   "   :global josIpamOffsets\n" . \
   "   :if ([:typeof \$josIpamIds] != \"array\") do={ :set josIpamIds [:toarray \"\"]; :set josIpamOffsets [:toarray \"\"] }\n" . \
   "   :local selected [:toarray \"\"]\n" . \
   "   :local pattern \"\"\n" . \
   "   :foreach src in={\"arp\";\"dhcp\";\"ppp\"} do={\n" . \
   "    :local ids (\$josIpamIds->\$src)\n" . \
   "    :local offset (\$josIpamOffsets->\$src)\n" . \
   "    :if (([:typeof \$offset] != \"num\") || (\$offset >= [:len \$ids])) do={\n" . \
   "     :if (\$src=\"arp\") do={ :set ids [/ip arp find where !invalid] }\n" . \
   "     :if (\$src=\"dhcp\") do={ :set ids [/ip dhcp-server lease find where status=\"bound\"] }\n" . \
   "     :if (\$src=\"ppp\") do={ :set ids [/ppp active find where service=\"pppoe\"] }\n" . \
   "     :set (\$josIpamIds->\$src) \$ids\n" . \
   "     :set offset 0\n" . \
   "    }\n" . \
   "    :foreach rid in=[:pick \$ids \$offset (\$offset+4)] do={\n" . \
   "     :do {\n" . \
   "      :local addr \"\"\n" . \
   "      :if (\$src=\"arp\") do={ :set addr [/ip arp get \$rid address] }\n" . \
   "      :if (\$src=\"dhcp\") do={ :set addr [/ip dhcp-server lease get \$rid active-address] }\n" . \
   "      :if (\$src=\"ppp\") do={ :set addr [/ppp active get \$rid address] }\n" . \
   "      :local ip [:tostr \$addr]\n" . \
   "      :if (([:typeof [:toip \$ip]]=\"ip\") && (\$ip!=\"0.0.0.0\") && ((\$selected->\$ip)!=true)) do={\n" . \
   "       :set (\$selected->\$ip) true\n" . \
   "       :local exact \"\"\n" . \
   "       :for pos from=0 to=([:len \$ip]-1) do={ :local ch [:pick \$ip \$pos (\$pos+1)]; :if (\$ch=\".\") do={ :set ch \"[.]\" }; :set exact (\$exact . \$ch) }\n" . \
   "       :if ([:len \$pattern]>0) do={ :set pattern (\$pattern . \"|\") }\n" . \
   "       :set pattern (\$pattern . \$exact)\n" . \
   "      }\n" . \
   "     } on-error={}\n" . \
   "    }\n" . \
   "    :set (\$josIpamOffsets->\$src) (\$offset+4)\n" . \
   "   }\n" . \
   "   :if ([:len \$pattern]>0) do={\n" . \
   "    :local hosts (\"^(\" . \$pattern . \")\\\$\")\n" . \
   "    :local targets (\"^(\" . \$pattern . \")(/32)?\\\$\")\n" . \
   "    :local peers [:toarray \"\"]\n" . \
   "    :local leases [:toarray \"\"]\n" . \
   "    :local sessions [:toarray \"\"]\n" . \
   "    :local queues [:toarray \"\"]\n" . \
   "    :local rules [:toarray \"\"]\n" . \
   "    :local nets [:toarray \"\"]\n" . \
   "    :foreach a in=[/ip arp print as-value proplist=address,mac-address,interface,status where address~\$hosts && !invalid] do={\n" . \
   "     :local port [:tostr (\$a->\"interface\")]\n" . \
   "     :local vid 0\n" . \
   "     :do { :set vid [/interface vlan get [find where name=\$port] vlan-id] } on-error={}\n" . \
   "     :set peers (\$peers,0); :set (\$peers->([:len \$peers]-1)) {ip=[:tostr (\$a->\"address\")];mac=[:tostr (\$a->\"mac-address\")];iface=\$port;vlan=\$vid;state=[:tostr (\$a->\"status\")]}\n" . \
   "    }\n" . \
   "    :foreach d in=[/ip dhcp-server lease print as-value proplist=active-address,active-mac-address,host-name,status where status=\"bound\" && active-address~\$hosts] do={\n" . \
   "     :set leases (\$leases,0); :set (\$leases->([:len \$leases]-1)) {ip=[:tostr (\$d->\"active-address\")];mac=[:tostr (\$d->\"active-mac-address\")];host=[:tostr (\$d->\"host-name\")];status=\"bound\"}\n" . \
   "    }\n" . \
   "    :foreach p in=[/ppp active print as-value proplist=name,address,caller-id where service=\"pppoe\" && address~\$hosts] do={\n" . \
   "     :set sessions (\$sessions,0); :set (\$sessions->([:len \$sessions]-1)) {ip=[:tostr (\$p->\"address\")];user=[:tostr (\$p->\"name\")];mac=[:tostr (\$p->\"caller-id\")]}\n" . \
   "    }\n" . \
   "    :foreach net in=[/ip address print as-value proplist=address where !dynamic && !disabled && !invalid] do={\n" . \
   "     :if ([:len \$nets]<32) do={ :set nets (\$nets,0); :set (\$nets->([:len \$nets]-1)) {cidr=[:tostr (\$net->\"address\")]} }\n" . \
   "    }\n" . \
   "    :foreach net in=[/ip dhcp-server network print as-value proplist=address] do={\n" . \
   "     :if ([:len \$nets]<64) do={ :set nets (\$nets,0); :set (\$nets->([:len \$nets]-1)) {cidr=[:tostr (\$net->\"address\")]} }\n" . \
   "    }\n" . \
   "    :if (\$r5Graph) do={ :do {\n" . \
   "     :foreach q in=[/queue simple print as-value proplist=.id,target,dst,packet-marks where !disabled && !invalid && target~\$targets] do={\n" . \
   "      :local target [:tostr (\$q->\"target\")]\n" . \
   "      :local dst [:tostr (\$q->\"dst\")]\n" . \
   "      :if ((\$target~\$targets) && ((\$dst=\"\") || (\$dst=\"0.0.0.0/0\"))) do={\n" . \
   "       :local end [:find \$target \"/\"]; :if ([:typeof \$end]!=\"num\") do={ :set end [:len \$target] }\n" . \
   "       :local qid (\$q->\".id\")\n" . \
   "       :set queues (\$queues,0); :set (\$queues->([:len \$queues]-1)) {ip=[:pick \$target 0 \$end];mark=[:tostr (\$q->\"packet-marks\")];rate=[:tostr [/queue simple get \$qid rate]];bytes=[:tostr [/queue simple get \$qid bytes]]}\n" . \
   "      }\n" . \
   "     }\n" . \
   "     :foreach rule in=[/ip firewall mangle print as-value proplist=.id,src-address,dst-address,new-packet-mark where !disabled && action=\"mark-packet\" && (src-address~\$targets || dst-address~\$targets)] do={\n" . \
   "      :local src [:tostr (\$rule->\"src-address\")]; :local dst [:tostr (\$rule->\"dst-address\")]\n" . \
   "      :local host \"\"; :local dir \"\"\n" . \
   "      :if ((\$src~\$targets) && ((\$dst=\"\") || (\$dst=\"0.0.0.0/0\"))) do={ :set host \$src; :set dir \"src\" }\n" . \
   "      :if ((\$dst~\$targets) && ((\$src=\"\") || (\$src=\"0.0.0.0/0\"))) do={ :set host \$dst; :set dir \"dst\" }\n" . \
   "      :if (\$host!=\"\") do={\n" . \
   "       :local end [:find \$host \"/\"]; :if ([:typeof \$end]!=\"num\") do={ :set end [:len \$host] }\n" . \
   "       :set rules (\$rules,0); :set (\$rules->([:len \$rules]-1)) {ip=[:pick \$host 0 \$end];dir=\$dir;mark=[:tostr (\$rule->\"new-packet-mark\")];bytes=[:tostr [/ip firewall mangle get (\$rule->\".id\") bytes]]}\n" . \
   "      }\n" . \
   "     }\n" . \
   "    } on-error={ :set queues [:toarray \"\"]; :set rules [:toarray \"\"] } }\n" . \
   "    :local packet {timestamp=\$stamp;arp=\$peers;ppp=\$sessions;dhcp=\$leases;queues=\$queues;mangle=\$rules;networks=\$nets}\n" . \
   "    :local encoded [:serialize to=json value=\$packet options=json.no-string-conversion]\n" . \
   "    :if ([:len \$encoded]>7800) do={\n" . \
   "     :set (\$packet->\"networks\") [:toarray \"\"]\n" . \
   "     :set encoded [:serialize to=json value=\$packet options=json.no-string-conversion]\n" . \
   "    }\n" . \
   "    :if ([:len \$encoded]>7800) do={\n" . \
   "     :set (\$packet->\"mangle\") [:toarray \"\"]\n" . \
   "     :set (\$packet->\"queues\") [:toarray \"\"]\n" . \
   "     :set encoded [:serialize to=json value=\$packet options=json.no-string-conversion]\n" . \
   "    }\n" . \
   "    :if ([:len \$encoded]<=7800) do={ :set hb ([:pick \$hb 0 ([:len \$hb]-1)] . \",\\\"ipam\\\":\" . \$encoded . \"}\") }\n" . \
   "   }\n" . \
   "  }\n" . \
   " } do={ :log warning \"ERP IPAM sample skipped\" }\n" . \
   "}\n" . \
   ":if (\$r5Graph && ([/system resource get cpu-load] < 70)) do={\n" . \
   " :onerror graphErr in={\n" . \
   "  :local before [:toarray \"\"]\n" . \
   "  :local first [/interface print stats as-value proplist=name,rx-byte,tx-byte where type=\"ether\"]\n" . \
   "  :local started [:timestamp]\n" . \
   "  :foreach item in=\$first do={\n" . \
   "   :local label [:tostr (\$item->\"name\")]\n" . \
   "   :local rx [:tonum (\$item->\"rx-byte\")]\n" . \
   "   :local tx [:tonum (\$item->\"tx-byte\")]\n" . \
   "   :if ((\$label!=\"\") && ([:typeof \$rx]=\"num\") && ([:typeof \$tx]=\"num\") && (\$rx>=0) && (\$tx>=0)) do={ :set (\$before->\$label) {\"rx\"=\$rx;\"tx\"=\$tx} }\n" . \
   "  }\n" . \
   "  :if ([:len \$before]>0) do={\n" . \
   "   :delay 1s\n" . \
   "   :local second [/interface print stats as-value proplist=name,rx-byte,tx-byte where type=\"ether\"]\n" . \
   "   :local elapsed ([:tonsec ([:timestamp] - \$started)] / 1000000)\n" . \
   "   :if ((\$elapsed>=500) && (\$elapsed<=5000)) do={\n" . \
   "    :local sumRx 0\n" . \
   "    :local sumTx 0\n" . \
   "    :local rates [:toarray \"\"]\n" . \
   "    :local ports [:toarray \"\"]\n" . \
   "    :foreach item in=\$second do={\n" . \
   "     :local label [:tostr (\$item->\"name\")]\n" . \
   "     :local old (\$before->\$label)\n" . \
   "     :local rx [:tonum (\$item->\"rx-byte\")]\n" . \
   "     :local tx [:tonum (\$item->\"tx-byte\")]\n" . \
   "     :if (([:typeof \$old]=\"array\") && ([:typeof \$rx]=\"num\") && ([:typeof \$tx]=\"num\")) do={\n" . \
   "      :local dr (\$rx - (\$old->\"rx\"))\n" . \
   "      :local dt (\$tx - (\$old->\"tx\"))\n" . \
   "      :if ((\$dr>=0) && (\$dt>=0)) do={\n" . \
   "       :set sumRx (\$sumRx+\$dr)\n" . \
   "       :set sumTx (\$sumTx+\$dt)\n" . \
   "       :set (\$rates->\$label) {\"rx\"=((\$dr * 8000) / \$elapsed);\"tx\"=((\$dt * 8000) / \$elapsed)}\n" . \
   "       :set ports (\$ports,\$label)\n" . \
   "      }\n" . \
   "     }\n" . \
   "    }\n" . \
   "    :local n [:len \$ports]\n" . \
   "    :if (\$n>0) do={\n" . \
   "     :local sendRate do={\n" . \
   "      :local body [:serialize to=json value=\$1 options=json.no-string-conversion]\n" . \
   "      /tool fetch url=\$2 http-method=post http-header-field=(\"Authorization: Bearer \" . \$3 . \",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)\") http-data=\$body check-certificate=yes http-max-redirect-count=0 duration=5s output=none\n" . \
   "     }\n" . \
   "     :if ((\$n=[:len \$first]) && (\$n=[:len \$second])) do={\n" . \
   "      :local sample {\"event_id\"=(\"traffic-\" . \$eventBase);\"event_type\"=\"traffic_sample\";\"timestamp\"=\$stamp;\"interface_name\"=\"aggregate\";\"rx_bps\"=((\$sumRx * 8000) / \$elapsed);\"tx_bps\"=((\$sumTx * 8000) / \$elapsed)}\n" . \
   "      \$sendRate \$sample \$endpoint \$token\n" . \
   "     }\n" . \
   "     :local slot (([:tonsec [/system resource get uptime]] / 30000000000) % \$n)\n" . \
   "     :local name (\$ports->\$slot)\n" . \
   "     :if ((\$name!=\"aggregate\") && ([:len \$name]<=64)) do={\n" . \
   "      :local rate (\$rates->\$name)\n" . \
   "      :local sample {\"event_id\"=(\"port-\" . \$eventBase);\"event_type\"=\"traffic_sample\";\"timestamp\"=\$stamp;\"interface_name\"=\$name;\"rx_bps\"=(\$rate->\"rx\");\"tx_bps\"=(\$rate->\"tx\")}\n" . \
   "      \$sendRate \$sample \$endpoint \$token\n" . \
   "     }\n" . \
   "    }\n" . \
   "   }\n" . \
   "  }\n" . \
   " } do={ :log warning \"JOS-R5: traffic sample unavailable\" }\n" . \
   "}\n" . \
   "\n" . \
   "}")
 :local proposed ""
 :local changed false
 :if ([:typeof [:find $original $startTag]]="num") do={
  :local restored [$strip $original $startTag $endTag]
  :local p ([$findUnique $original $digestTag]+[:len $digestTag])
  :local checksum [:pick $original $p ($p+128)]
  :if ([:convert $restored from=raw transform=sha512 to=hex]!=$checksum) do={ :error "The original source changed after install; review before restoring" }
  :if ($restoring) do={ :set proposed $restored; :set changed true } else={
   :local payloadAt ($p+129)
   :local payloadEnd [:find $original $endTag $payloadAt]
   :if ([:typeof $payloadEnd]!="num") do={ :error "Incomplete monitor payload" }
   :local previous [:pick $original $payloadAt $payloadEnd]
   :if ($previous=$payload) do={ :put "JOS-R5 monitor update is already installed" } else={
    :if ([:convert $previous from=raw transform=sha512 to=hex]!="8a79c62c6d00fc1a5f4dbf6a24fa74523b47e5ad1ef1f7944c9029643b0bd3d8754db6fc981ea76232b477ad72cdbffbcda2d00ef403a04c8f0d82469bbe0b8f") do={ :error "Unknown or edited monitor payload; previous monitor kept" }
    :set proposed ([:pick $original 0 $payloadAt] . $payload . [:pick $original $payloadEnd [:len $original]])
    :if ([$strip $proposed $startTag $endTag]!=$restored) do={ :error "Original source verification failed" }
    :set changed true
   }
  }
 } else={
  :if ($restoring) do={ :error "No JOS-R5 update to restore" }
  :local primary ":local endpoint \"https://erp.jupiterbd.net/api/network-ingest/1\""
  :local secondary ":local endpoint \"https://jupiterbd-erp.jupiteronlinebd.workers.dev/api/network-ingest/1\""
  :if (([:typeof [:find $original $primary]]!="num") && ([:typeof [:find $original $secondary]]!="num")) do={ :error "Wrong HTTPS sender or router ID; expected JOS-R5 HTTPS #1" }
  :local endpointPos [$findUnique $original ":local endpoint "]
  :local keyPos [$findUnique $original ":local token "]
  :local eventPos [$findUnique $original ":local eventBase "]
  :local heartbeatPos [$findUnique $original ":local hb "]
  :local nextLine [:find $original "\n" $heartbeatPos]
  :local hbMarker "http-data=\$hb "
  :local sendPos [$findUnique $original $hbMarker]
  :if (([:typeof $nextLine]!="num") || ($keyPos>=$heartbeatPos) || ($endpointPos>=$heartbeatPos) || ($eventPos>=$heartbeatPos) || ($sendPos<=$nextLine)) do={ :error "Unrecognized heartbeat layout" }
  :local pos ($nextLine+1)
  :set proposed $original

  # Disable only the recognized old sampler. The original lines stay inside a reversible guard.
  :if ([:typeof [:find $proposed "traffic_sample"]]="num") do={
   :local a [$findUnique $proposed ":global jupiterTrafficRx 0"]
   :local trafficEndMarker "http-data=\$trafficEvent check-certificate=yes output=none"
   :local z [$findUnique $proposed $trafficEndMarker]
   :set z ($z+[:len $trafficEndMarker])
   :if (($a<=$sendPos) || ($z<=$a) || (($z-$a)>1400) || ([:typeof [:find [:pick $proposed $a $z] "/interface monitor-traffic aggregate once"] ]!="num")) do={ :error "Unrecognized traffic sampler; original kept" }
   :set proposed [$guardRegion $proposed $a $z $startTag $endTag]
  }
  :if ([:typeof [:find $proposed "josIpamPending"]]="num") do={
   :local ipamMarker ":if (\$collectDiscovery && ((\$targetConfig->\"ipam\")"
   :local a [$findUnique $proposed $ipamMarker]
   :local tail "} do={ :log warning \"ERP IPAM sample skipped\" }"
   :local z [$findUnique $proposed $tail]
   :local tailLine [:find $proposed "\n" ($z+[:len $tail]-1)]
   :if ([:typeof $tailLine]!="num") do={ :error "Unrecognized IPAM end of line" }
   :local closeAt ($tailLine+1)
   :if (([:pick $proposed $closeAt ($closeAt+1)]!="}") || ($a<=$sendPos) || ($z<=$a) || (($closeAt-$z)>53)) do={ :error "Unrecognized IPAM sampler; original kept" }
   :set proposed [$guardRegion $proposed $a ($closeAt+1) $startTag $endTag]
  }
  # Reuse a successful policy GET for the original sender's target list.
  :local getPrefix ":local targetResponse [/tool fetch url=(\$endpoint . \"/ping-targets\")"
  :if ([:typeof [:find $proposed $getPrefix]]="num") do={
   :local a [$findUnique $proposed $getPrefix]
   :local lineEnd [:find $proposed "\n" $a]
   :if (([:typeof $lineEnd]!="num") || ($a<=$sendPos)) do={ :error "Unrecognized target list request" }
   :local lastChar [:pick $proposed ($lineEnd-1) $lineEnd]
   :local z $lineEnd
   :if ($lastChar="\r") do={ :set z ($z-1) }
   :if ([:pick $proposed ($z-1) $z]!="]") do={ :error "Custom target list request; original kept" }
   :local reuseReply ":set josR5SharedReply \$targetResponse\n}\n:local targetResponse \$josR5SharedReply"
   :set proposed [$insertAt $proposed $z $reuseReply $startTag $endTag]
   :local checkReply ":if ([:typeof \$josR5SharedReply]!=\"array\") do={"
   :set proposed [$insertAt $proposed $a $checkReply $startTag $endTag]
  }
  :local checksum [:convert $original from=raw transform=sha512 to=hex]
  :set proposed [$insertAt $proposed $pos ($digestTag . $checksum . "\n" . $payload) $startTag $endTag]
  :if ([$strip $proposed $startTag $endTag]!=$original) do={ :error "Rollback check failed; original kept" }
  :set changed true
 }
 :local scheduleFor do={
  :local key $1
  :local event ("/system script run " . $key)
  :local slashEvent ("/system/script/run " . $key)
  :local jobs [/system scheduler find where on-event=$event || on-event=$key || on-event=$slashEvent]
  :if ([:len $jobs]!=1) do={ :error ("Expected one scheduler for " . $key) }
  :return [:pick $jobs 0]
 }
 :local intervalTag "# JOS-R5 prior scheduler intervals "
 :local savedAt [:find $original $intervalTag]
 :local saved ([:typeof $savedAt]="num")
 :local schedules ((!$restoring) || $saved)
 :local agentJob
 :local monitorJob
 :local agentBefore
 :local monitorBefore
 :local agentAfter 30s
 :local monitorAfter 1m
 :if ($schedules) do={
  :set agentJob [$scheduleFor "jos-erp-router-agent"]
  :set monitorJob [$scheduleFor "jos-erp-telemetry-heartbeat"]
  :set agentBefore [/system scheduler get $agentJob interval]
  :set monitorBefore [/system scheduler get $monitorJob interval]
  :if ($saved && $restoring) do={
   :local a ($savedAt+[:len $intervalTag])
   :local z [:find $original $endTag $a]
   :local bar [:find $original "|" $a]
   :if (([:typeof $bar]!="num") || ([:typeof $z]!="num") || ($bar>=$z)) do={ :error "Invalid saved scheduler intervals" }
   :set agentAfter [:totime [:pick $original $a $bar]]
   :set monitorAfter [:totime [:pick $original ($bar+1) $z]]
   :if (([:typeof $agentAfter]!="time") || ([:typeof $monitorAfter]!="time")) do={ :error "Invalid saved scheduler intervals" }
  }
  :if ((!$saved) && (!$restoring)) do={
   :if (!$changed) do={ :set proposed $original }
   :set proposed ($startTag . $intervalTag . [:tostr $agentBefore] . "|" . [:tostr $monitorBefore] . $endTag . $proposed)
   :set changed true
  }
 }
 :if ($changed) do={
  :if ([:len $proposed]>=64000) do={ :error "Monitor exceeds the RouterOS source size guard" }
  :local compiled [:parse $proposed]
  :if ([:typeof $compiled]!="code") do={ :error "RouterOS could not parse the monitor" }
 }
 :if ([/system script get $sid source]!=$original) do={ :error "Monitor changed during update; retry" }
 :local agentTouched false
 :local monitorTouched false
 :local sourceTouched false
 :onerror applyErr in={
  :if ($schedules) do={
   :if (([$scheduleFor "jos-erp-router-agent"]!=$agentJob) || ([$scheduleFor "jos-erp-telemetry-heartbeat"]!=$monitorJob)) do={ :error "Scheduler changed during update" }
   :if (([/system scheduler get $agentJob interval]!=$agentBefore) || ([/system scheduler get $monitorJob interval]!=$monitorBefore)) do={ :error "Interval changed during update" }
   :if ($agentBefore!=$agentAfter) do={ /system scheduler set $agentJob interval=$agentAfter; :set agentTouched true }
   :if ($monitorBefore!=$monitorAfter) do={ /system scheduler set $monitorJob interval=$monitorAfter; :set monitorTouched true }
   :if (([/system scheduler get $agentJob interval]!=$agentAfter) || ([/system scheduler get $monitorJob interval]!=$monitorAfter)) do={ :error "Schedule read-back differed" }
  }
  :if ($changed) do={
   /system script set $sid source=$proposed
   :set sourceTouched true
   :if ([/system script get $sid source]!=$proposed) do={ :error "Source read-back differed" }
  }
 } do={
  :if ($sourceTouched) do={ /system script set $sid source=$original }
  :if ($monitorTouched) do={ /system scheduler set $monitorJob interval=$monitorBefore }
  :if ($agentTouched) do={ /system scheduler set $agentJob interval=$agentBefore }
  :error "Update failed; check monitor and scheduler intervals"
 }
 :if ($restoring) do={ :put "Previous JOS-R5 monitor restored" } else={
  :if ($changed) do={ :put "JOS-R5 monitor updated" }
  :put "JOS-R5 verified: PPPoE 30s, monitoring 60s"
 }
}
