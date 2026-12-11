import { buildMikrotikTelemetrySource } from "./mikrotik-telemetry-source";

const routerOsString=(value:string)=>JSON.stringify(value).replace(/\$/g,()=>"\\$");
function installerOrigin(value:string){
 const parsed=new URL(value);
 if(parsed.protocol!=="https:"||parsed.username||parsed.password||parsed.pathname!=="/"||parsed.search||parsed.hash)throw new Error("A trusted HTTPS ERP origin is required.");
 return parsed.origin;
}

// Quote the program once for both add and upgrade. Escape RouterOS variable interpolation.
function installerSource(source:string):string {
  const lines=source.split("\n").map((line,i,all)=>
    JSON.stringify(i+1===all.length?line:line+"\n").replace(/\$/g,()=>"\\$"));
  return "  :local newSource ("+lines.join(" . \\\n    ")+");\n  :local checkedProgram [:parse $newSource];";
}

// Refuse an unapproved second control writer before either script is changed.
// The legacy script may be called from a telemetry source instead of a scheduler.
function pppoeWriterPreflight():string {
 return String.raw`{
 :local oldAgent [/system script find where name="jupiterbd-erp-pppoe-agent"]
 :local oldJos [/system script find where name="JOS-ERP"]
 :if (([:len $oldAgent]>0) || ([:len $oldJos]>0)) do={ :error "Legacy PPPoE writer detected. Migrate its approved telemetry/scheduler hook first; existing scripts and credentials are unchanged." }
 :foreach oldId in=[/system script find] do={
  :local priorSource [/system script get $oldId source]
  :if (([:typeof [:find $priorSource "/api/mikrotik/pppoe-agents/"]]="num") || ([:typeof [:find $priorSource "jupiterbd-erp-pppoe-agent"]]="num") || ([:typeof [:find $priorSource "/system script run JOS-ERP"]]="num") || ([:typeof [:find $priorSource "/system script run \"JOS-ERP\""]]="num")) do={ :error "Legacy PPPoE hook detected. Review its migration before installing canonical control; no changes made." }
 }
 :foreach oldId in=[/system scheduler find] do={
  :local priorEvent [/system scheduler get $oldId on-event]
  :if (($priorEvent="JOS-ERP") || ([:typeof [:find $priorEvent "jupiterbd-erp-pppoe-agent"]]="num") || ([:typeof [:find $priorEvent "/api/mikrotik/pppoe-agents/"]]="num") || ([:typeof [:find $priorEvent "/system script run JOS-ERP"]]="num") || ([:typeof [:find $priorEvent "/system script run \"JOS-ERP\""]]="num")) do={ :error "Legacy PPPoE scheduler hook detected. Review its migration first; no changes made." }
 }
}`;
}

// Reuse the exact ownership/token/scheduler checks used immediately before each
// write. Prepare both programs once, so a predictable second-script failure
// cannot happen after the first script was already upgraded.
function preparedInstallerBlock(installer:string,sourceName:string,mutation:string){
 const sourceStart=installer.indexOf("  :local newSource (");
 const checksStart=installer.indexOf("  :local scriptIds [/system script find where name=$scriptName];",sourceStart);
 const writeStart=installer.indexOf("    :onerror "+mutation+" in={",checksStart);
 const openUpgrade=installer.indexOf("  :if ([:len $scriptIds]=1) do={",checksStart);
 if(sourceStart<0||checksStart<=sourceStart||openUpgrade<=checksStart||writeStart<=openUpgrade)throw Error("Canonical installer preflight boundary changed.");
 const declaration=installer.slice(sourceStart,checksStart)
  .replace(":local newSource (",":local "+sourceName+" (")
  .replace(":local checkedProgram [:parse $newSource];",":local "+sourceName+"Checked [:parse $"+sourceName+"];");
 if(!declaration.includes(":parse $"+sourceName+"]"))throw Error("Canonical installer parse boundary changed.");
 const prefix=installer.slice(0,sourceStart),checks=installer.slice(checksStart,writeStart);
 return {
  declaration,
  preflight:prefix+checks+"  }\n}",
  apply:prefix+"  :local newSource $"+sourceName+";\n"+installer.slice(checksStart),
 };
}

function combinedCanonicalInstaller(monitor:string,control:string):string{
 const m=preparedInstallerBlock(monitor,"josPreparedMonitorSource","upgradeTelemetryError");
 const c=preparedInstallerBlock(control,"josPreparedControlSource","upgradeError");
 // Per-script rollback remains local. An unexpected apply failure does not
 // undo a previously completed script or scheduler operation.
 return "{\n"+m.declaration+"\n"+c.declaration+"\n"+m.preflight+"\n"+c.preflight+"\n"+m.apply+"\n"+c.apply+"\n}";
}

function discoveryLines():string[]{
  return [
    ':onerror optionalDiscoveryError in={',
    '  :global jbdDiscoveryUptime',
    '  :local up [/system resource get uptime]',
    '  :if ([:typeof $jbdDiscoveryUptime]="nothing") do={ :set jbdDiscoveryUptime 0s }',
    '  :if (($up < $jbdDiscoveryUptime) || (($up - $jbdDiscoveryUptime) >= 5m)) do={',
    '    :set jbdDiscoveryUptime $up',
    '    :local discovered [:toarray ""]',
    '    :local n 0',
    '    :onerror lldpError in={',
    '      :local peers [/ip neighbor print as-value proplist=address,mac-address,identity,interface,platform]',
    '      :global jbdNeighborOffset',
    '      :if (([:typeof $jbdNeighborOffset]!="num") || ($jbdNeighborOffset>=[:len $peers])) do={ :set jbdNeighborOffset 0 }',
    '      :local stop ($jbdNeighborOffset+60)',
    '      :local chunk [:pick $peers $jbdNeighborOffset $stop]',
    '      :set jbdNeighborOffset $stop',
    '      :foreach peer in=$chunk do={',
    '        :if ($n<60) do={',
    '          :set ($discovered->[:len $discovered]) {source="lldp_mndp";address=[:tostr ($peer->"address")];mac=[:tostr ($peer->"mac-address")];identity=[:tostr ($peer->"identity")];platform=[:tostr ($peer->"platform")];interface=[:tostr ($peer->"interface")]}',
    '          :set n ($n+1)',
    '        }',
    '      }',
    '    } do={ :log warning "Optional LLDP/MNDP scan unavailable" }',
    '    :local a 0',
    '    :onerror arpError in={',
    '      :local arpRows [/ip arp print as-value proplist=address,mac-address,interface]',
    '      :global jbdArpOffset',
    '      :if (([:typeof $jbdArpOffset]!="num") || ($jbdArpOffset>=[:len $arpRows])) do={ :set jbdArpOffset 0 }',
    '      :local stop ($jbdArpOffset+60)',
    '      :local chunk [:pick $arpRows $jbdArpOffset $stop]',
    '      :set jbdArpOffset $stop',
    '      :foreach arp in=$chunk do={',
    '        :if ($a<60) do={',
    '          :local hw [:tostr ($arp->"mac-address")]',
    '          :if ([:len $hw]>0) do={',
    '            :set ($discovered->[:len $discovered]) {source="arp";address=[:tostr ($arp->"address")];mac=$hw;identity="";platform="";interface=[:tostr ($arp->"interface")]}',
    '            :set a ($a+1)',
    '          }',
    '        }',
    '      }',
    '    } do={ :log warning "Optional ARP read unavailable" }',
    ':local pppoeBridgeRows [:toarray ""]',
    ':global jbdBridgeOffset',
    ':local sessions [/ppp active find where service="pppoe"]',
    ':if (([:typeof $jbdBridgeOffset]!="num") || ($jbdBridgeOffset>=[:len $sessions])) do={ :set jbdBridgeOffset 0 }',
    ':local end ($jbdBridgeOffset+40)',
    ':if ($end>[:len $sessions]) do={ :set end [:len $sessions] }',
    ':onerror pppoeBridgeReadError in={',
    '  :foreach activeId in=[:pick $sessions $jbdBridgeOffset $end] do={',
    '      :local pppName [:tostr [/ppp active get $activeId name]]',
    '      :local callerMac [:tostr [/ppp active get $activeId caller-id]]',
    '      :if ([:len $pppName]>0 && [:len $callerMac]>0) do={',
    '        :local bridgeInterface ""',
    '        :local vlanId ""',
    '        :local bridgeHostIds [/interface bridge host find where mac-address=$callerMac]',
    '        :if ([:len $bridgeHostIds]=1) do={',
    '          :local bridgeHost [:pick $bridgeHostIds 0]',
    '          :set bridgeInterface [:tostr [/interface bridge host get $bridgeHost on-interface]]',
    '          :set vlanId [:tostr [/interface bridge host get $bridgeHost vid]]',
    '        }',
    '        :set ($pppoeBridgeRows->[:len $pppoeBridgeRows]) {"pppoe_username"=$pppName;"caller_id_mac"=$callerMac;"bridge_interface"=$bridgeInterface;"vlan_id"=$vlanId}',
    '      }',
    '  }',
    '  :set jbdBridgeOffset $end',
    '} do={ :log warning "Optional PPPoE bridge mapping read unavailable" }',
    ':local discoveryBody [:serialize to=json value={records=$discovered;"pppoe_bridge"=$pppoeBridgeRows} options=json.no-string-conversion]',
    '    :if ([:len $discoveryBody]<60000) do={',
    '      :onerror discoveryPostError in={ /tool fetch url=($api . "/discovery") http-method=post http-header-field=$headers http-data=$discoveryBody output=none check-certificate=yes } do={ :log warning ("Optional discovery upload failed: " . $discoveryPostError) }',
    '    }',
    '  }',
    '} do={ :log warning ("Optional Router Agent discovery block skipped: " . $optionalDiscoveryError) }',
  ];
}

// Requests are bounded by UTF-8 bytes, not JavaScript/RouterOS character
// counts. Native serialization also preserves literal names and scalar types.
function batchTransportLines():string[]{
 return String.raw`:local josByteLength do={
 :local josText [:tostr $1]
 :local josCount 0
 :local josPos 0
 :while ($josPos < [:len $josText]) do={
  :local josPart [:pick $josText $josPos ($josPos+4096)]
  :set josCount ($josCount+([:len [:convert $josPart from=raw to=hex]]/2))
  :set josPos ($josPos+4096)
 }
 :return $josCount
}
:local josUploadBatch do={
 :local batchApi $1
 :local batchHeaders $2
 :local batchRows $3
 :local batchExpected $4
 :local batchStream $5
 :local byteLength $6
 :local batchSummary $7
 :local batchProfiles $8
:local postBatch do={
 :local postApi $1
 :local postHeaders $2
 :local postBody $3
 :local postPhase $4
 :local downloaded
 :onerror requestError in={
  :set downloaded [/tool fetch url=($postApi . "/poll") http-method=post http-header-field=$postHeaders http-data=$postBody output=user as-value check-certificate=yes http-max-redirect-count=0]
 } do={
  :local detail [:tostr $requestError]
  :local reason "transport_failed"
  :foreach status in={400;401;403;404;409;413;429;500;502;503;504} do={
   :if ([:typeof [:find $detail ("Status " . $status)]]="num") do={ :set reason ("http_" . $status) }
  }
  :if ([:typeof [:find $detail "timeout"]]="num") do={ :set reason "transport_timeout" }
  :if (([:typeof [:find $detail "certificate"]]="num") || ([:typeof [:find $detail "SSL"]]="num")) do={ :set reason "tls_verification_failed" }
  :if ([:typeof [:find $detail "resolve"]]="num") do={ :set reason "dns_resolution_failed" }
  :if ([:typeof [:find $detail "not enough permissions"]]="num") do={ :set reason "routeros_permission_denied" }
  :error ("pppoe_batch_" . $postPhase . "_" . $reason)
 }
 :local decoded
 :onerror decodeError in={ :set decoded [:deserialize from=json value=($downloaded->"data") options=json.no-string-conversion] } do={ :error ("pppoe_batch_" . $postPhase . "_response_json_invalid") }
 :return $decoded
}
 :local rowCount [:len $batchRows]
 :if ($rowCount>50000) do={ :error "pppoe_batch_row_limit" }
 :local envelope {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1;"sync_batch"={version=1;stream=$batchStream;phase="begin";expected=$batchExpected;"defer_if_not_due"=true}}
 :if (($batchStream="sessions") && ([:len $batchSummary]>0)) do={ :set ($envelope->"pppoe_summary") $batchSummary }
 :local body [:serialize to=json value=$envelope options=json.no-string-conversion]
 :if ([$byteLength $body]>=48000) do={ :error "pppoe_batch_request_limit" }
 :local reply [$postBatch $batchApi $batchHeaders $body "begin"]
 :local deferred ($reply->"sync_batch_deferred")
 :if ([:typeof $deferred]!="nothing") do={
  :local retrySeconds ($deferred->"retry_after_seconds")
  :local maximumRetry 300
  :if ($batchStream="sessions") do={ :set maximumRetry 30 }
  :if ((($reply->"success")!=true) || ([:typeof ($reply->"sync_batch")]!="nothing") || ([:typeof ($reply->"commands")]!="nothing") || ([:typeof ($reply->"operations")]!="nothing") || (($deferred->"version")!=1) || (($deferred->"stream")!=$batchStream) || (($deferred->"phase")!="begin") || (($deferred->"reason")!="snapshot_not_due") || ([:typeof $retrySeconds]!="num")) do={ :error "pppoe_batch_deferral_unverified" }
  :if (($retrySeconds<1) || ($retrySeconds>$maximumRetry)) do={ :error "pppoe_batch_deferral_unverified" }
  :return $reply
 }
 :local receipt ($reply->"sync_batch")
 :local generation ($receipt->"generation")
 :if ((($reply->"success")!=true) || (($receipt->"version")!=1) || (($receipt->"stream")!=$batchStream) || (($receipt->"phase")!="begin") || (($receipt->"next_offset")!=0) || (($receipt->"complete")!=false) || ([:typeof $generation]!="str") || ([:len $generation]!=36)) do={ :error "pppoe_batch_begin_unverified" }
 :local offset 0
 :local batchBytes 0
 :local batchPages 0
 :while ($offset<$rowCount) do={
  :local stop $offset
  :local pageRows [:toarray ""]
  :set envelope {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1;"sync_batch"={version=1;stream=$batchStream;phase="page";generation=$generation;offset=$offset;rows=$pageRows}}
  :local pageBytes [$byteLength [:serialize to=json value=$envelope options=json.no-string-conversion]]
  :local pageFull false
  :while (($stop<$rowCount) && (($stop-$offset)<200) && ($pageFull=false)) do={
   :local nextRow ($batchRows->$stop)
   :local rowBody ""
   :onerror rowSerializeError in={ :set rowBody [:serialize to=json value=$nextRow options=json.no-string-conversion] } do={ :error "pppoe_batch_row_serialize_failed" }
   :local rowBytes [$byteLength $rowBody]
   :if (($pageBytes+$rowBytes+1)>=48000) do={
    :if ($stop=$offset) do={ :error "pppoe_batch_row_too_large" }
    :set pageFull true
   } else={
    :set ($pageRows->[:len $pageRows]) $nextRow
    :set pageBytes ($pageBytes+$rowBytes+1)
    :set stop ($stop+1)
   }
  }
  :set envelope {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1;"sync_batch"={version=1;stream=$batchStream;phase="page";generation=$generation;offset=$offset;rows=$pageRows}}
  :onerror pageSerializeError in={ :set body [:serialize to=json value=$envelope options=json.no-string-conversion] } do={ :error "pppoe_batch_page_serialize_failed" }
  :if ([$byteLength $body]>=48000) do={ :error "pppoe_batch_request_limit" }
  :set batchBytes ($batchBytes+[$byteLength $body])
  :set batchPages ($batchPages+1)
  :if (($batchBytes>16777216) || ($batchPages>1024)) do={ :error "pppoe_batch_total_limit" }
  :set reply [$postBatch $batchApi $batchHeaders $body "page"]
  :set receipt ($reply->"sync_batch")
  :if ((($reply->"success")!=true) || (($receipt->"version")!=1) || (($receipt->"stream")!=$batchStream) || (($receipt->"phase")!="page") || (($receipt->"generation")!=$generation) || (($receipt->"next_offset")!=$stop) || (($receipt->"complete")!=false)) do={ :error "pppoe_batch_page_unverified" }
  :set offset $stop
 }
 :set envelope {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1;"sync_batch"={version=1;stream=$batchStream;phase="commit";generation=$generation}}
 :if (($batchStream="sessions") && ([:len $batchProfiles]>0)) do={ :set ($envelope->"profiles") $batchProfiles }
 :local commitReady true
 :onerror commitSerializeError in={ :set body [:serialize to=json value=$envelope options=json.no-string-conversion] } do={ :set commitReady false }
 :if (($commitReady=false) || ([$byteLength $body]>=48000)) do={
  :set envelope {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1;"sync_batch"={version=1;stream=$batchStream;phase="commit";generation=$generation}}
  :set body [:serialize to=json value=$envelope options=json.no-string-conversion]
 }
 :if ([$byteLength $body]>=48000) do={ :error "pppoe_batch_request_limit" }
 :set reply [$postBatch $batchApi $batchHeaders $body "commit"]
 :set receipt ($reply->"sync_batch")
 :if ((($reply->"success")!=true) || (($receipt->"version")!=1) || (($receipt->"stream")!=$batchStream) || (($receipt->"phase")!="commit") || (($receipt->"generation")!=$generation) || (($receipt->"next_offset")!=$rowCount) || (($receipt->"complete")!=true)) do={ :error "pppoe_batch_commit_unverified" }
 :return $reply
}`.split("\n");
}

function inventoryLines():string[]{
 return String.raw`:local inventoryStage "cadence"
:onerror inventoryError in={
 :global josPppoeInventoryUptime
 :global josPppoeInventoryAttempt
 :global josPppoeInventoryRetryAt
 :local inventoryNow [/system resource get uptime]
 :local inventoryDue false
 :if ([:typeof $josPppoeInventoryUptime]!="time") do={ :set inventoryDue true } else={
  :if (($inventoryNow<$josPppoeInventoryUptime) || (($inventoryNow-$josPppoeInventoryUptime)>=5m)) do={ :set inventoryDue true }
 }
 :if ([:typeof $josPppoeInventoryAttempt]="time") do={
  :if (($inventoryNow>=$josPppoeInventoryAttempt) && (($inventoryNow-$josPppoeInventoryAttempt)<1m)) do={ :set inventoryDue false }
 }
 :if ([:typeof $josPppoeInventoryRetryAt]="time") do={
  :if (($inventoryNow<$josPppoeInventoryRetryAt) && (($josPppoeInventoryRetryAt-$inventoryNow)<=5m)) do={ :set inventoryDue false } else={ :set josPppoeInventoryRetryAt }
 }
 :if ($inventoryDue=true) do={
  :set josPppoeInventoryAttempt $inventoryNow
  :local inventoryRows [:toarray ""]
  :local inventoryExpected {pppoe=0;hotspot=0;profile=0;pool=0;queue=0}
  :set inventoryStage "pppoe_capture"
  :foreach item in=[/ppp secret print as-value proplist=name,profile,disabled,service] do={
   :if ((($item->"service")="pppoe") || (($item->"service")="any")) do={
    :if (([:len $inventoryRows]>=50000) || ([:typeof ($item->"disabled")]!="bool")) do={ :error "inventory_unverified" }
    :set ($inventoryRows->[:len $inventoryRows]) {kind="pppoe";name=[:tostr ($item->"name")];profile=[:tostr ($item->"profile")];disabled=($item->"disabled");service=[:tostr ($item->"service")]}
    :set ($inventoryExpected->"pppoe") (($inventoryExpected->"pppoe")+1)
   }
  }
  :set inventoryStage "hotspot_capture"
  :foreach item in=[/ip hotspot user print as-value proplist=name,profile,disabled] do={
   :if (([:len $inventoryRows]>=50000) || ([:typeof ($item->"disabled")]!="bool")) do={ :error "inventory_unverified" }
   :set ($inventoryRows->[:len $inventoryRows]) {kind="hotspot";name=[:tostr ($item->"name")];profile=[:tostr ($item->"profile")];disabled=($item->"disabled")}
   :set ($inventoryExpected->"hotspot") (($inventoryExpected->"hotspot")+1)
  }
  :set inventoryStage "profile_capture"
  :foreach item in=[/ppp profile print as-value proplist=name] do={
   :if ([:len $inventoryRows]>=50000) do={ :error "inventory_row_limit" }
   :set ($inventoryRows->[:len $inventoryRows]) {kind="profile";name=[:tostr ($item->"name")]}
   :set ($inventoryExpected->"profile") (($inventoryExpected->"profile")+1)
  }
  :set inventoryStage "pool_capture"
  :foreach item in=[/ip pool print as-value proplist=name] do={
   :if ([:len $inventoryRows]>=50000) do={ :error "inventory_row_limit" }
   :set ($inventoryRows->[:len $inventoryRows]) {kind="pool";name=[:tostr ($item->"name")]}
   :set ($inventoryExpected->"pool") (($inventoryExpected->"pool")+1)
  }
  :set inventoryStage "queue_capture"
  :foreach item in=[/queue simple print as-value proplist=name] do={
   :if ([:len $inventoryRows]>=50000) do={ :error "inventory_row_limit" }
   :set ($inventoryRows->[:len $inventoryRows]) {kind="queue";name=[:tostr ($item->"name")]}
   :set ($inventoryExpected->"queue") (($inventoryExpected->"queue")+1)
  }
  :local emptyRows [:toarray ""]
  :set inventoryStage "upload"
  :local inventoryReceipt [$josUploadBatch $api $headers $inventoryRows $inventoryExpected "inventory" $josByteLength $emptyRows $emptyRows]
  :local inventoryDeferred ($inventoryReceipt->"sync_batch_deferred")
  :if ([:typeof $inventoryDeferred]="array") do={
   :local retrySeconds ($inventoryDeferred->"retry_after_seconds")
   :set josPppoeInventoryRetryAt ([/system resource get uptime]+[:totime ([:tostr $retrySeconds] . "s")])
   :log info ("JOS ERP pppoe_inventory_batch_deferred reason=snapshot_not_due retry_after_seconds=" . $retrySeconds)
  } else={
   :if (($inventoryReceipt->"sync_batch"->"complete")!=true) do={ :error "pppoe_batch_commit_unverified" }
   :set josPppoeInventoryUptime [/system resource get uptime]
   :set josPppoeInventoryRetryAt
  }
 }
} do={
 :local reason "routeros_capture_failed"
 :local detail [:tostr $inventoryError]
 :if (($detail~"^pppoe_batch_[a-z0-9_]+\$") || ($detail="inventory_unverified") || ($detail="inventory_row_limit")) do={ :set reason $detail }
 :if ([:typeof [:find $detail "not enough permissions"]]="num") do={ :set reason "routeros_permission_denied" }
 :log warning ("JOS ERP pppoe_inventory_batch_unavailable stage=" . $inventoryStage . " reason=" . $reason)
}`.split("\n");
}

function subscriberSummaryLines():string[]{
 return String.raw`:local pppoeSummary [:toarray ""]
:local summaryReady false
:local summaryClock [/system resource get uptime]
:if ($activeComplete=true) do={
 :onerror summaryError in={
  :local names [:toarray ""]
  :local activeNames [:toarray ""]
  :local total 0
  :local online 0
  :local disabled 0
  :foreach item in=$activeRows do={ :set ($activeNames->("ppp:" . ($item->"name"))) true }
  :foreach item in=[/ppp secret print as-value proplist=name,service,disabled] do={
   :if ((($item->"service")="pppoe") || (($item->"service")="any")) do={
    :if (([:typeof ($item->"disabled")]!="bool") || ([:len [:tostr ($item->"name")]]=0)) do={ :error "pppoe_summary_unverified" }
    :local key ("ppp:" . [:tostr ($item->"name")])
    :if ([:typeof ($names->$key)]!="bool") do={
     :set total ($total+1)
     :if (($activeNames->$key)=true) do={ :set online ($online+1) }
     :set ($names->$key) false
    }
    :if ((($item->"disabled")=true) && (($names->$key)!=true)) do={ :set disabled ($disabled+1); :set ($names->$key) true }
   }
  }
  :set pppoeSummary {version=1;complete=true;total=$total;online=$online;disabled=$disabled}
  :set summaryClock [/system resource get uptime]
  :set summaryReady true
 } do={ :log warning "JOS ERP pppoe_summary_unavailable" }
}`.split("\n");
}

function sessionPollLines(includePing:boolean):string[]{
 const lines=String.raw`:local basePoll {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1}
:if ($summaryReady=true) do={ :set ($basePoll->"pppoe_summary") $pppoeSummary }
:local pollPayload $basePoll
:local pollBody ""
:local useSessionBatch false
:if ($activeComplete=true) do={
 :if ([:len $activeRows]<=200) do={
  :onerror inlineSerializeError in={
  :set ($pollPayload->"active_sessions_complete") true
  :set ($pollPayload->"active_sessions") $activeRows
  :if ($profileReady=true) do={ :set ($pollPayload->"profiles") $profileRows }
  :set ($pollPayload->"olt_neighbors") $oltNeighbors
  :set pollBody [:serialize to=json value=$pollPayload options=json.no-string-conversion]
  :if ([$josByteLength $pollBody]>=48000) do={
   :set pollPayload $basePoll
   :set ($pollPayload->"active_sessions_complete") true
   :set ($pollPayload->"active_sessions") $activeRows
   :if ($profileReady=true) do={ :set ($pollPayload->"profiles") $profileRows }
   :set pollBody [:serialize to=json value=$pollPayload options=json.no-string-conversion]
  }
  :if ([$josByteLength $pollBody]>=48000) do={
   :set pollPayload $basePoll
   :set ($pollPayload->"active_sessions_complete") true
   :set ($pollPayload->"active_sessions") $activeRows
   :set pollBody [:serialize to=json value=$pollPayload options=json.no-string-conversion]
  }
  :if ([$josByteLength $pollBody]>=48000) do={ :set useSessionBatch true }
  } do={ :set useSessionBatch true }
 } else={ :set useSessionBatch true }
}
:local pollResult
:local response [:toarray ""]
:local pollReceived false
:if ($useSessionBatch=true) do={
 :global josPppoeSessionsUptime
 :global josPppoeSessionsRetryAt
 :local sessionsNow [/system resource get uptime]
 :local sessionDue true
 :if ([:typeof $josPppoeSessionsUptime]="time") do={
  :if (($sessionsNow>=$josPppoeSessionsUptime) && (($sessionsNow-$josPppoeSessionsUptime)<30s)) do={ :set sessionDue false }
 }
 :if ([:typeof $josPppoeSessionsRetryAt]="time") do={
  :if (($sessionsNow<$josPppoeSessionsRetryAt) && (($josPppoeSessionsRetryAt-$sessionsNow)<=30s)) do={ :set sessionDue false } else={ :set josPppoeSessionsRetryAt }
 }
 :if ($sessionDue=true) do={
  :onerror sessionBatchError in={
   :local sessionExpected {sessions=[:len $activeRows]}
   :set response [$josUploadBatch $api $headers $activeRows $sessionExpected "sessions" $josByteLength $pppoeSummary $profileRows]
   :local sessionsDeferred ($response->"sync_batch_deferred")
   :if ([:typeof $sessionsDeferred]="array") do={
    :local retrySeconds ($sessionsDeferred->"retry_after_seconds")
    :set josPppoeSessionsRetryAt ([/system resource get uptime]+[:totime ([:tostr $retrySeconds] . "s")])
    :log info ("JOS ERP pppoe_sessions_batch_deferred reason=snapshot_not_due retry_after_seconds=" . $retrySeconds)
   } else={
    :if (($response->"sync_batch"->"complete")!=true) do={ :error "pppoe_batch_commit_unverified" }
    :set josPppoeSessionsUptime $sessionsNow
    :set josPppoeSessionsRetryAt
    :set pollReceived true
   }
  } do={
   :local reason "routeros_batch_failed"
   :local detail [:tostr $sessionBatchError]
   :if ($detail~"^pppoe_batch_[a-z0-9_]+\$") do={ :set reason $detail }
   :log warning ("JOS ERP pppoe_sessions_batch_unavailable reason=" . $reason)
  }
 }
}
:if ($pollReceived=false) do={
 :if (($activeComplete=false) || ($useSessionBatch=true)) do={
  :set pollPayload {"agent_version"="1.24";"ipam_binding_version"=1;"pppoe_operations_version"=1;"defer_operations"=true}
  :local summaryAge ([/system resource get uptime]-$summaryClock)
  :if (($summaryReady=true) && ($summaryAge>=0s) && ($summaryAge<1m)) do={ :set ($pollPayload->"pppoe_summary") $pppoeSummary }
  :set pollBody [:serialize to=json value=$pollPayload options=json.no-string-conversion]
 }
 :if ([$josByteLength $pollBody]>=48000) do={ :log warning "JOS ERP pppoe_poll_request_limit"; :return "" }
 :onerror pollError in={ :set pollResult [/tool fetch url=($api . "/poll") http-method=post http-header-field=$headers http-data=$pollBody output=user as-value check-certificate=yes] } do={ :log error "JOS ERP pppoe_poll_unavailable"; :return "" }
 :onerror decodeError in={ :set response [:deserialize from=json value=($pollResult->"data") options=json.no-string-conversion] } do={ :log error "JOS ERP pppoe_response_json_invalid"; :return "" }
}
:if (($response->"success")!=true) do={ :log warning "JOS ERP pppoe_poll_unverified"; :return "" }`.split("\n");
 // A canonical control-only program never publishes a neighbor snapshot;
 // discovery belongs to the independently authenticated telemetry program.
 return includePing?lines:lines.filter(line=>!line.includes(':set ($pollPayload->"olt_neighbors")'));
}

function routerAgentSourceLines(token: string, api: string, includePing: boolean): string[] {
  // Comma concatenation flattens a RouterOS dictionary into its parent array.
  // Append row objects by index so JSON arrays and receipt counts retain rows.
  const lines = [
    ':if ([:len [/system script job find where script="jos-erp-router-agent"]] > 1) do={ :return "" }',
    ':local token "' + token + '"',
    ':local api ' + routerOsString(api),
    ':local headers ("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)")',
    ...batchTransportLines(),
    ':local profileRows [:toarray ""]',
    ':local profileReady false',
    ':onerror profilesError in={ :if ([/ppp profile print count-only]<=500) do={ :set profileRows [/ppp profile print as-value proplist=name,rate-limit,local-address,remote-address]; :set profileReady true } } do={ :log warning "JOS ERP pppoe_profiles_unavailable" }',
    ':local activeRows [:toarray ""]',
    ':local activeKickRows [:toarray ""]',
    ':local activeComplete false',
    ':onerror activeReadError in={',
    ':foreach activeId in=[/ppp active find] do={',
    '  :local activeName [/ppp active get $activeId name]',
    '  :local activeService [/ppp active get $activeId service]',
    '  :if ($activeService="pppoe") do={',
    '    :if ([:len $activeRows]>=50000) do={ :error "pppoe_active_row_limit" }',
    '    :local activeSessionId [:tostr [/ppp active get $activeId session-id]]',
    '    :local activeUptime [/ppp active get $activeId uptime]',
    '    :local activeClock [/system resource get uptime]',
    '    :if (([:typeof $activeUptime]!="time") || ([:typeof $activeClock]!="time")) do={ :error "pppoe_session_clock_invalid" }',
    '    :set ($activeRows->[:len $activeRows]) {name=[:tostr $activeName];"session_id"=$activeSessionId;"session_uptime"=[:tostr $activeUptime]}',
    '    :set ($activeKickRows->[:len $activeKickRows]) {name=[:tostr $activeName];"session_id"=$activeSessionId;id=$activeId;uptime=$activeUptime;clock=$activeClock}',
    '  }',
    '}',
    ':set activeComplete true',
    '} do={ :set activeRows [:toarray ""]; :set activeKickRows [:toarray ""]; :log warning "JOS ERP pppoe_active_snapshot_unavailable" }',
    ...subscriberSummaryLines(),
    // Read-only RouterOS neighbor discovery; no SNMP credentials or active scans.
    ':local oltNeighbors [:toarray ""]',
    ':global josLegacyDiscovery',
    ':if ($josLegacyDiscovery = true) do={',
    ':onerror oltNeighborError in={',
    '  :local candidates [/ip neighbor print as-value proplist=address,mac-address,identity,interface,platform]',
    '  :local candidateCount 0',
    '  :foreach neighbor in=$candidates do={',
    '    :if ($candidateCount<100) do={',
    '      :local ip [:tostr ($neighbor->"address")]',
    '      :local hw [:tostr ($neighbor->"mac-address")]',
    '      :local name [:tostr ($neighbor->"identity")]',
    '      :local port [:tostr ($neighbor->"interface")]',
    '      :local platform [:tostr ($neighbor->"platform")]',
    '      :set ($oltNeighbors->[:len $oltNeighbors]) {address=$ip;mac=$hw;identity=$name;interface=$port;platform=$platform}',
    '      :set candidateCount ($candidateCount+1)',
    '    }',
    '  }',
    '} do={ :log warning "Optional JOS ERP OLT neighbor read unavailable" }',
    '}',
    ...sessionPollLines(includePing),
    ...(includePing ? [':local policy ($response->"collection")', ':set josLegacyDiscovery (($policy->"discovery") = true)'] : []),
    ':onerror routerPingBlockError in={',
    '  :local pingTime [:tostr ($response->"server_timestamp")]',
    '  :if (([:tostr ($response->"ping_due")]="true") && ([:len $pingTime]>15)) do={',
    '    :local pingTargets ($response->"telemetry_targets")',
    '    :local pingRows [:toarray ""]',
    '    :foreach pingTarget in=$pingTargets do={',
    '      :local targetKey [:tostr ($pingTarget->"target_key")]',
    '      :local targetName [:tostr ($pingTarget->"name")]',
    '      :local targetAddress [:tostr ($pingTarget->"address")]',
    '      :local knownTarget false',
    '      :if (($targetKey="google") || ($targetKey="facebook") || ($targetKey="youtube") || ($targetKey="whatsapp") || ($targetKey="imo") || ($targetKey="cloudflare")) do={ :set knownTarget true }',
    '      :if (($knownTarget=true) && ([:len $targetAddress]>0)) do={',
    '        :local pingReceived 0',
    '        :onerror pingTargetError in={ :set pingReceived [/ping address=$targetAddress count=3 interval=300ms] } do={ :set pingReceived 0 }',
    '        :local pingLoss (100 - (($pingReceived*100)/3))',
    '        :local pingStatus "offline"',
    '        :if ($pingReceived>0) do={ :set pingStatus "online" }',
    '        :local pingEventId ("agent-ping-" . $pingTime . "-" . $targetKey)',
    '        :set ($pingRows->[:len $pingRows]) {"event_id"=$pingEventId;"target_key"=$targetKey;"target_label"=$targetName;"target_address"=$targetAddress;status=$pingStatus;"packet_loss"=$pingLoss;sent=3;received=$pingReceived}',
    '      }',
    '    }',
    '    :if ([:len $pingRows]>0) do={',
    '      :local pingRowsJson [:serialize to=json value=$pingRows options=json.no-string-conversion]',
    '      :local pingTimeJson [:serialize to=json value=$pingTime]',
    '      :local pingBody ("{\\"timestamp\\":" . $pingTimeJson . ",\\"samples\\":" . $pingRowsJson . "}")',
    '      :onerror pingUploadError in={ /tool fetch url=($api . "/ping") http-method=post http-header-field=$headers http-data=$pingBody output=none check-certificate=yes; :log info "JOS ERP live ping telemetry uploaded" } do={ :log warning ("JOS ERP ping telemetry upload failed: " . $pingUploadError) }',
    '    }',
    '  }',
    '} do={ :log warning ("JOS ERP Router Agent ping block skipped: " . $routerPingBlockError) }',
    ':local results [:toarray ""]',
    ':foreach command in=($response->"commands") do={',
    '  :local commandId ($command->"id")',
    '  :local controlVersion ($command->"control_version")',
    '  :local username ($command->"username")',
    '  :local password ($command->"password")',
    '  :local service ($command->"service")',
    '  :local profile ($command->"profile")',
    '  :local profileWarning [:tostr ($command->"profile_warning")]',
    '  :local profileSynced true',
    '  :if ([:len $profileWarning]>0) do={ :set profileSynced false }',
    '  :local enabled ($command->"enabled")',
    '  :local forcePassword ($command->"force_password")',
    '  :local operation "sync"',
    '  :local hasCallerId false',
    '  :foreach commandKey,commandValue in=$command do={',
    '    :if ($commandKey="operation") do={ :set operation $commandValue }',
    '    :if ($commandKey="caller_id") do={ :set hasCallerId true }',
    '  }',
    '  :local operationToken ($command->"operation_token")',
    '  :local callerId ($command->"caller_id")',
    '  :local callerRead false',
    '  :local callerObserved ""',
    '  :local callerChanged false',
    '  :local result {id=$commandId;"control_version"=$controlVersion;success=false;username=$username;profile=$profile;"profile_synced"=false;"profile_warning"="";enabled=false;online=false;error="not applied"}',
    String.raw`  :if ($operation="kick") do={
    :local sessionId ($command->"session_id")
    :local sessionUptimeSeconds ($command->"session_uptime_seconds")
    :set result {id=$commandId;operation="kick";"operation_token"=$operationToken;"control_version"=$controlVersion;username=$username;"session_id"=$sessionId;"session_uptime_seconds"=$sessionUptimeSeconds;success=false;kicked=false;error="pppoe_kick_unverified"}
    :onerror kickError in={
      :if (([:typeof $commandId]!="num") || ([:typeof $controlVersion]!="num")) do={ :error "invalid_kick_identity" }
      :if (($commandId<1) || ($commandId>9007199254740991) || ($controlVersion<0) || ($controlVersion>9007199254740991)) do={ :error "invalid_kick_identity" }
      :if (([:typeof $username]!="str") || ([:len $username]=0) || ([:typeof $sessionId]!="str") || ([:len $sessionId]=0) || ([:typeof $operationToken]!="str") || ([:len $operationToken]!=36)) do={ :error "invalid_kick_command" }
      :if ([:typeof $sessionUptimeSeconds]!="num") do={ :error "invalid_kick_uptime" }
      :if (($sessionUptimeSeconds<3) || ($sessionUptimeSeconds>315576000)) do={ :error "invalid_kick_uptime" }
      :local capturedRows [:toarray ""]
      :foreach captured in=$activeKickRows do={
        :if ((($captured->"name")=$username) && (($captured->"session_id")=$sessionId)) do={ :set ($capturedRows->[:len $capturedRows]) $captured }
      }
      :if ([:len $capturedRows]!=1) do={ :error "kick_snapshot_unavailable" }
      :local captured [:pick $capturedRows 0]
      :local capturedNs [:tonsec ($captured->"uptime")]
      :local capturedClockNs [:tonsec ($captured->"clock")]
      :if (($capturedNs/1000000000)!=$sessionUptimeSeconds) do={ :error "kick_snapshot_changed" }
      :local matching [:toarray ""]
      :foreach liveId in=[/ppp active find where name=$username] do={
        :if (([/ppp active get $liveId service]="pppoe") && ([:tostr [/ppp active get $liveId session-id]]=$sessionId)) do={ :set matching ($matching,$liveId) }
      }
      :if ([:len $matching]!=1) do={ :error "exact_session_unavailable" }
      :local kickId [:pick $matching 0]
      :if ($kickId!=($captured->"id")) do={ :error "session_changed" }
      :if (([:tostr [/ppp active get $kickId name]]!=$username) || ([/ppp active get $kickId service]!="pppoe") || ([:tostr [/ppp active get $kickId session-id]]!=$sessionId)) do={ :error "session_changed" }
      :local currentUptime [/ppp active get $kickId uptime]
      :local currentClock [/system resource get uptime]
      :if (([:typeof $currentUptime]!="time") || ([:typeof $currentClock]!="time")) do={ :error "kick_clock_unavailable" }
      :local elapsedNs ([:tonsec $currentClock]-$capturedClockNs)
      :local driftNs ([:tonsec $currentUptime]-$capturedNs-$elapsedNs)
      :if (($elapsedNs<0) || ($driftNs < -1000000000) || ($driftNs>1000000000)) do={ :error "kick_session_replaced" }
      /ppp active remove $kickId
      :local remains false
      :foreach liveId in=[/ppp active find where name=$username] do={
        :if (([/ppp active get $liveId service]="pppoe") && ([:tostr [/ppp active get $liveId session-id]]=$sessionId)) do={ :set remains true }
      }
      :if ($remains=true) do={ :error "kick_not_verified" }
      :set ($result->"success") true
      :set ($result->"kicked") true
      :set ($result->"error") ""
    } do={ :set ($result->"error") "pppoe_kick_unverified" }
  } else={`,
    '  :onerror commandError in={',
    '    :if (([:typeof $commandId]!="num") || ($operation!="sync")) do={ :error "invalid_sync_command" }',
    '    :if (($commandId<1) || ($commandId>9007199254740991)) do={ :error "invalid_sync_identity" }',
    '    :if (([:typeof $username]!="str") || ([:len $username]=0) || ([:typeof $password]!="str") || ([:typeof $profile]!="str") || ([:typeof $service]!="str") || ($service!="pppoe") || ([:typeof $enabled]!="bool") || ([:typeof $forcePassword]!="bool")) do={ :error "invalid_sync_fields" }',
    '    :if (($forcePassword=true) && ([:len $password]=0)) do={ :error "password_update_missing" }',
    '    :if ($hasCallerId=true) do={',
    '      :if (([:typeof $callerId]!="str") || ([:typeof $operationToken]!="str") || ([:len $operationToken]!=36)) do={ :error "invalid_mac_command" }',
    '      :if (($callerId!="") && !($callerId~"^[0-9A-F]{2}(:[0-9A-F]{2}){5}\\$")) do={ :error "invalid_mac_policy" }',
    '    }',
    '    :local disabled true',
    '    :if ($enabled=true) do={ :set disabled false }',
    '    :local secretIds [/ppp secret find where name=$username]',
    '    :if ([:len $secretIds]>1) do={ :error "Multiple PPP secrets match this username; resolve duplicates before syncing" }',
    '    :if ([:len $secretIds]=0) do={',
    '      :if ([:len $password]=0) do={ :error "Secret is missing on router and ERP password is empty" }',
    '      :local availableProfiles [:toarray ""]',
    '      :if ([:len $profile]>0) do={ :set availableProfiles [/ppp profile find where name=$profile] }',
    '      :if ([:len $availableProfiles]!=1) do={',
    '        :local defaultProfiles [/ppp profile find where name="default"]',
    '        :if ([:len $defaultProfiles]!=1) do={ :error "pppoe_default_profile_unavailable" }',
    '        :set profile "default"',
    '        :set profileSynced false',
    '        :set profileWarning "pppoe_profile_default_fallback"',
    '      }',
    '      :if ($hasCallerId=true) do={',
    '        /ppp secret add name=$username password=$password service=$service profile=$profile disabled=$disabled caller-id=$callerId',
    '      } else={ /ppp secret add name=$username password=$password service=$service profile=$profile disabled=$disabled }',
    '    } else={',
    '      :local secretId [:pick $secretIds 0]',
    '      :local oldProfile [/ppp secret get $secretId profile]',
    '      :local oldService [/ppp secret get $secretId service]',
    '      :local oldDisabled [/ppp secret get $secretId disabled]',
    '      :if (($oldService!="pppoe") && ($oldService!="any")) do={ :error "secret_not_pppoe" }',
    '      :if ($hasCallerId=true) do={',
    '        :local oldCallerId [:tostr [/ppp secret get $secretId caller-id]]',
    '        :if ($oldCallerId!=$callerId) do={ /ppp secret set $secretId caller-id=$callerId; :set callerChanged true }',
    '      }',
    '      :if (($forcePassword=true) && ([:len $password]>0)) do={ /ppp secret set $secretId password=$password }',
    '      :if (([:len $profile]>0) && ($oldProfile!=$profile)) do={',
    '        :onerror profileError in={ /ppp secret set $secretId profile=$profile } do={',
    '          :set profileSynced false',
    '          :set profileWarning "pppoe_profile_update_failed"',
    '        }',
    '      }',
    '      :if (($oldService!=$service) || ($oldDisabled!=$disabled)) do={ /ppp secret set $secretId service=$service disabled=$disabled }',
    '      :local currentProfile [/ppp secret get $secretId profile]',
    '      :if (($oldProfile!=$currentProfile) || ($oldService!=$service) || ($enabled=false) || ($callerChanged=true)) do={',
    '        :foreach liveId in=[/ppp active find where name=$username] do={',
    '          :if ([/ppp active get $liveId service]="pppoe") do={ /ppp active remove $liveId }',
    '        }',
    '      }',
    '    }',
    '    :local finalIds [/ppp secret find where name=$username]',
    '    :if ([:len $finalIds]!=1) do={ :error "Router did not return exactly one matching secret" }',
    '    :local finalId [:pick $finalIds 0]',
    '    :local finalDisabled [/ppp secret get $finalId disabled]',
    '    :local finalService [/ppp secret get $finalId service]',
    '    :local finalProfile [/ppp secret get $finalId profile]',
    '    :if (($profileWarning="pppoe_profile_default_fallback") && ($finalProfile!="default")) do={ :error "pppoe_default_profile_readback_mismatch" }',
    '    :if ([:typeof $finalDisabled]!="bool") do={ :error "disabled_readback_invalid" }',
    '    :if ($hasCallerId=true) do={',
    '      :set callerObserved [:tostr [/ppp secret get $finalId caller-id]]',
    '      :set callerRead true',
    '      :if ($callerObserved!=$callerId) do={ :error "mac_readback_mismatch" }',
    '    }',
    '    :if ($finalService!=$service) do={ :error "Router did not apply the requested PPPoE service" }',
    '    :if (([:len $profile]>0) && ($finalProfile!=$profile)) do={ :set profileSynced false; :if ([:len $profileWarning]=0) do={ :set profileWarning "Router kept a different PPPoE profile; service state was applied." } }',
    '    :local finalEnabled false',
    '    :if ($finalDisabled=false) do={ :set finalEnabled true }',
    '    :local finalActive [:toarray ""]',
    '    :foreach activeId in=[/ppp active find where name=$username] do={',
    '      :if ([/ppp active get $activeId service]="pppoe") do={ :set finalActive ($finalActive,$activeId) }',
    '    }',
    '    :if ($finalEnabled!=$enabled) do={ :error "Router PPPoE enabled state does not match requested state" }',
    '    :if (($enabled=false) && ([:len $finalActive]>0)) do={ :error "PPPoE session still active after disable" }',
    '    :set result {id=$commandId;"control_version"=$controlVersion;success=true;username=$username;service=$finalService;profile=$finalProfile;"profile_synced"=$profileSynced;"profile_warning"=$profileWarning;enabled=$finalEnabled;online=([:len $finalActive]>0);error=""}',
    '  } do={ :set result {id=$commandId;"control_version"=$controlVersion;success=false;username=$username;profile=$profile;"profile_synced"=$profileSynced;"profile_warning"=$profileWarning;enabled=false;online=false;error="pppoe_router_action_failed"} }',
    '    :if ($hasCallerId=true) do={',
    '      :set ($result->"operation") "sync"',
    '      :set ($result->"operation_token") $operationToken',
    '      :if ($callerRead=true) do={ :set ($result->"caller_id") $callerObserved }',
    '    }',
    '  }',
    '  :set ($results->[:len $results]) $result',
    '}',
    ':if ([:len $results]>0) do={',
    '  :local ackBody [:serialize to=json value={results=$results} options=json.no-string-conversion]',
    '  :onerror ackError in={',
    '    :local ackResponse [/tool fetch url=($api . "/ack") http-method=post http-header-field=$headers http-data=$ackBody output=user as-value check-certificate=yes]',
    '    :local ackReceipt [:deserialize from=json value=($ackResponse->"data") options=json.no-string-conversion]',
    '    :if (($ackReceipt->"success")!=true) do={ :error "ack_rejected" }',
    '    :local ackAccepted ($ackReceipt->"accepted")',
    '    :local ackFailed ($ackReceipt->"failed")',
    '    :if (([:typeof $ackAccepted]!="num") || ([:typeof $ackFailed]!="num")) do={ :error "ack_receipt_invalid" }',
    '    :if (($ackAccepted<0) || ($ackFailed<0) || (($ackAccepted+$ackFailed)!=[:len $results])) do={ :error "ack_receipt_incomplete" }',
    '    :if ($ackFailed>0) do={ :log warning "JOS ERP pppoe_apply_failed_recorded" } else={ :log info "JOS ERP pppoe_ack_verified" }',
    '  } do={ :log warning "JOS ERP pppoe_ack_unverified" }',
    '}',
    String.raw`:local binding ($response->"ipam_binding")
:if ([:typeof $binding]="array") do={
 :onerror transportIssue in={
  :local addr [:toip ($binding->"ip")]
  :local mac [:tostr ($binding->"mac")]
  :local tag [:tostr ($binding->"owner_tag")]
  :local owner [:pick $tag 2 [:len $tag]]
  :local kind [:tostr ($binding->"kind")]
  :local ack {token=[:tostr ($binding->"token")];success=false;kind=$kind;ip=[:tostr $addr];owner=$owner;mac=$mac}
  :onerror mismatch in={
   :if (([:typeof $addr]!="ip") || ([:len $mac]!=17) || ([:pick $tag 0 2]!="u:")) do={ :error "Invalid address binding" }
   :local sessions [/ppp active find where address=$addr]
   :local assigned [/ppp secret find where remote-address=$addr]
   :local leases [/ip dhcp-server lease find where address=$addr]
   :local bound [/ip dhcp-server lease find where active-address=$addr]
   :if ($kind="dhcp") do={
    :if (([:len $sessions]>0) || ([:len $assigned]>0) || ([:len $bound]!=1) || ([:len $leases]>1)) do={ :error "Address owner changed" }
    :local rid [:pick $bound 0]
    :if (([:len $leases]=1) && ([:pick $leases 0]!=$rid)) do={ :error "Another DHCP reservation exists" }
    :if (([/ip dhcp-server lease get $rid status]!="bound") || ([:tostr [/ip dhcp-server lease get $rid active-mac-address]]!=$mac) || [/ip dhcp-server lease get $rid disabled]) do={ :error "Lease changed" }
    :if ([/ip dhcp-server lease get $rid dynamic]) do={ /ip dhcp-server lease make-static $rid }
    :local check [/ip dhcp-server lease find where address=$addr]
    :if ([:len $check]!=1) do={ :error "Lease readback uncertain" }
    :set rid [:pick $check 0]
    :if ([/ip dhcp-server lease get $rid dynamic] || ([:tostr [/ip dhcp-server lease get $rid mac-address]]!=$mac)) do={ :error "Static lease not confirmed" }
   } else={
    :if (($kind!="pppoe") || ([:len $leases]>0) || ([:len $bound]>0) || ([:len $sessions]!=1)) do={ :error "Address owner changed" }
    :local sid [:pick $sessions 0]
    :if (([/ppp active get $sid service]!="pppoe") || ([:tostr [/ppp active get $sid name]]!=$owner) || ([:tostr [/ppp active get $sid caller-id]]!=$mac)) do={ :error "PPPoE session changed" }
    :local users [/ppp secret find where name=$owner]
    :if ([:len $users]!=1) do={ :error "Local secret missing or ambiguous" }
    :local rid [:pick $users 0]
    :local svc [/ppp secret get $rid service]
    :if ((($svc!="any") && ($svc!="pppoe")) || [/ppp secret get $rid disabled]) do={ :error "Local secret unavailable" }
    :foreach other in=$assigned do={ :if ($other!=$rid) do={ :error "Another reservation exists" } }
    :local prior [:tostr [/ppp secret get $rid remote-address]]
    :if (($prior!="") && ($prior!="0.0.0.0") && ($prior!=[:tostr $addr])) do={ :error "Different remote address configured" }
    :if ($prior!=[:tostr $addr]) do={ /ppp secret set $rid remote-address=$addr }
    :if (([:tostr [/ppp secret get $rid remote-address]]!=[:tostr $addr]) || ([:tostr [/ppp secret get $rid name]]!=$owner)) do={ :error "Secret readback failed" }
   }
   :set ($ack->"success") true
  } do={ :log warning "ERP fixed IP request could not be verified" }
  :local responseBody [:serialize to=json value={"ipam_binding"=$ack} options=json.no-string-conversion]
  /tool fetch url=($api . "/ack") http-method=post http-header-field=$headers http-data=$responseBody output=none check-certificate=yes
 } do={ :log warning "ERP fixed IP acknowledgement unavailable" }
}`,
    ...inventoryLines(),
    ':onerror accountingBlockError in={',
    '  :local accountingDue [:tostr ($response->"accounting_due")]',
    '  :if ($accountingDue="true") do={',
    '    :local accountingUrl ($response->"accounting_endpoint")',
    '    :local sampleTime ($response->"server_timestamp")',
    '    :local interfaceRows [:toarray ""]',
    '    :onerror interfaceStatsError in={ :set interfaceRows [/interface print stats as-value proplist=name,rx-byte,tx-byte] } do={ :set interfaceRows [/interface print as-value proplist=name,rx-byte,tx-byte] }',
    '    :local byteCounters [:toarray ""]',
    '    :foreach counterRow in=$interfaceRows do={',
    '      :local interfaceName [:tostr ($counterRow->"name")]',
    '      :if (([:len $interfaceName]>8) && ([:pick $interfaceName 0 7]="<pppoe-") && ([:pick $interfaceName ([:len $interfaceName]-1) [:len $interfaceName]]=">")) do={',
    '        :local counterUser [:pick $interfaceName 7 ([:len $interfaceName]-1)]',
    '        :set ($byteCounters->$counterUser) ((:tostr ($counterRow->"tx-byte")) . "/" . (:tostr ($counterRow->"rx-byte")))',
    '      }',
    '    }',
    '    :local activeRowsForAccounting [/ppp active print as-value proplist=name,session-id,caller-id,address,service,uptime]',
    '    :local ipv6UsedRows [:toarray ""]',
    '    :onerror ipv6PoolReadError in={ :set ipv6UsedRows [/ipv6 pool used print as-value proplist=info,prefix] } do={ :log warning "JOS ERP IPv6 pool read unavailable; accounting continues" }',
    '    :local ipv6PrefixByUser [:toarray ""]',
    '    :foreach ipv6UsedRow in=$ipv6UsedRows do={',
    '      :local ipv6Username [:tostr ($ipv6UsedRow->"info")]',
    '      :local ipv6AssignedPrefix [:tostr ($ipv6UsedRow->"prefix")]',
    '      :if (([:len $ipv6Username]>0) && ([:len $ipv6AssignedPrefix]>0)) do={ :set ($ipv6PrefixByUser->$ipv6Username) $ipv6AssignedPrefix }',
    '    }',
    '    :local ipv6NeighborRows [:toarray ""]',
    '    :onerror ipv6NeighborReadError in={ :set ipv6NeighborRows [/ipv6 neighbor print as-value proplist=address,interface,status] } do={ :log warning "JOS ERP IPv6 neighbor read unavailable; accounting continues" }',
    '    :local ipv6AddressByUser [:toarray ""]',
    '    :foreach ipv6NeighborRow in=$ipv6NeighborRows do={',
    '      :local ipv6NeighborAddress [:tostr ($ipv6NeighborRow->"address")]',
    '      :local ipv6NeighborInterface [:tostr ($ipv6NeighborRow->"interface")]',
    '      :local ipv6NeighborStatus [:tostr ($ipv6NeighborRow->"status")]',
    '      :if (([:len $ipv6NeighborInterface]>8) && ([:pick $ipv6NeighborInterface 0 7]="<pppoe-") && ([:pick $ipv6NeighborInterface ([:len $ipv6NeighborInterface]-1) [:len $ipv6NeighborInterface]]=">") && (($ipv6NeighborStatus="reachable") || ($ipv6NeighborStatus="stale"))) do={',
    '        :local ipv6NeighborUsername [:pick $ipv6NeighborInterface 7 ([:len $ipv6NeighborInterface]-1)]',
    '        :local ipv6NeighborFirstHex [:pick $ipv6NeighborAddress 0 1]',
    '        :if (([:len $ipv6NeighborAddress]>2) && (($ipv6NeighborFirstHex="2") || ($ipv6NeighborFirstHex="3"))) do={ :set ($ipv6AddressByUser->$ipv6NeighborUsername) $ipv6NeighborAddress }',
    '      }',
    '    }',
    '    :local batchJson "["',
    '    :local batchCount 0',
    '    :local batchNo 0',
    '    :local skippedStats 0',
    '    :foreach row in=$activeRowsForAccounting do={',
    '      :if ([:tostr ($row->"service")]="pppoe") do={',
    '        :local username [:tostr ($row->"name")]',
    '        :local sessionId [:tostr ($row->"session-id")]',
    '        :local bytePair [:tostr ($byteCounters->$username)]',
    '        :local separator [:find $bytePair "/"]',
    '        :local download',
    '        :local upload',
    '        :if ([:typeof $separator]="num") do={',
    '          :set download [:tonum [:pick $bytePair 0 $separator]]',
    '          :set upload [:tonum [:pick $bytePair ($separator+1) [:len $bytePair]]]',
    '        }',
    '        :if (([:len $username]>0) && ([:len $sessionId]>0) && ([:typeof $download]="num") && ([:typeof $upload]="num") && ($download>=0) && ($upload>=0)) do={',
    '          :local usernameJson [:serialize to=json value=$username options=json.no-string-conversion]',
    '          :local sessionIdJson [:serialize to=json value=$sessionId options=json.no-string-conversion]',
    '          :local callerIdJson [:serialize to=json value=[:tostr ($row->"caller-id")] options=json.no-string-conversion]',
    '          :local remoteIpJson [:serialize to=json value=[:tostr ($row->"address")] options=json.no-string-conversion]',
    '          :local ipv6PrefixJson [:serialize to=json value=[:tostr ($ipv6PrefixByUser->$username)] options=json.no-string-conversion]',
    '          :local ipv6AddressJson [:serialize to=json value=[:tostr ($ipv6AddressByUser->$username)] options=json.no-string-conversion]',
    '          :local sessionUptimeJson [:serialize to=json value=[:tostr ($row->"uptime")] options=json.no-string-conversion]',
    '          :local uploadJson [:serialize to=json value=$upload options=json.no-string-conversion]',
    '          :local downloadJson [:serialize to=json value=$download options=json.no-string-conversion]',
    '          :local recordJson ("{\\"pppoe_username\\":" . $usernameJson . ",\\"session_id\\":" . $sessionIdJson . ",\\"caller_id\\":" . $callerIdJson . ",\\"remote_ip\\":" . $remoteIpJson . ",\\"ipv6_prefix\\":" . $ipv6PrefixJson . ",\\"ipv6_address\\":" . $ipv6AddressJson . ",\\"session_uptime\\":" . $sessionUptimeJson . ",\\"upload_bytes_total\\":" . $uploadJson . ",\\"download_bytes_total\\":" . $downloadJson . "}")',
    '          :if ($batchCount>0) do={ :set batchJson ($batchJson . ",") }',
    '          :set batchJson ($batchJson . $recordJson)',
    '          :set batchCount ($batchCount+1)',
    '        } else={ :set skippedStats ($skippedStats+1) }',
    '      }',
    '      :if ($batchCount>=10) do={',
    '        :set batchJson ($batchJson . "]")',
    '        :local eventId ("agent-u-" . $sampleTime . "-" . $batchNo)',
    '        :local eventIdJson [:serialize to=json value=$eventId options=json.no-string-conversion]',
    '        :local sampleTimeJson [:serialize to=json value=$sampleTime options=json.no-string-conversion]',
    '        :local payload ("{\\"event_id\\":" . $eventIdJson . ",\\"timestamp\\":" . $sampleTimeJson . ",\\"records\\":" . $batchJson . "}")',
    '        :onerror accountingError in={ /tool fetch url=$accountingUrl http-method=post http-header-field=$headers http-data=$payload output=none check-certificate=yes } do={ :log error ("JOS ERP usage upload failed: " . $accountingError); :return "" }',
    '        :set batchJson "["',
    '        :set batchCount 0',
    '        :set batchNo ($batchNo+1)',
    '      }',
    '    }',
    '    :if ($batchCount>0) do={',
    '      :set batchJson ($batchJson . "]")',
    '      :local eventId ("agent-u-" . $sampleTime . "-" . $batchNo)',
    '      :local eventIdJson [:serialize to=json value=$eventId options=json.no-string-conversion]',
    '      :local sampleTimeJson [:serialize to=json value=$sampleTime options=json.no-string-conversion]',
    '      :local payload ("{\\"event_id\\":" . $eventIdJson . ",\\"timestamp\\":" . $sampleTimeJson . ",\\"records\\":" . $batchJson . "}")',
    '      :onerror accountingError in={ /tool fetch url=$accountingUrl http-method=post http-header-field=$headers http-data=$payload output=none check-certificate=yes } do={ :log error ("JOS ERP usage upload failed: " . $accountingError); :return "" }',
    '    }',
    '    :if ($skippedStats=0) do={',
    '      :local completeId ("agent-u-" . $sampleTime . "-complete")',
    '      :local completeIdJson [:serialize to=json value=$completeId options=json.no-string-conversion]',
    '      :local completeTimeJson [:serialize to=json value=$sampleTime options=json.no-string-conversion]',
    '      :local completePayload ("{\\"event_id\\":" . $completeIdJson . ",\\"timestamp\\":" . $completeTimeJson . ",\\"records\\":[],\\"snapshot_complete\\":true}")',
    '      :onerror completeError in={ /tool fetch url=$accountingUrl http-method=post http-header-field=$headers http-data=$completePayload output=none check-certificate=yes } do={ :log error ("JOS ERP snapshot completion failed: " . $completeError) }',
    '    } else={ :log warning ("JOS ERP PPPoE snapshot incomplete; counters missing for " . $skippedStats . " active session(s).") }',
    '  }',
    '} do={ :log warning ("JOS ERP accounting block skipped; command poll remains active: " . $accountingBlockError) }',
    ...(includePing ? [':if ($josLegacyDiscovery) do={', ...discoveryLines(), '}'] : []),
  ];
  if (!includePing) {
    const pingStart = lines.indexOf(':onerror routerPingBlockError in={');
    const pingEnd = lines.indexOf(':local results [:toarray ""]');
    const neighborsStart=lines.indexOf(':local oltNeighbors [:toarray ""]');
    const neighborsEnd=lines.findIndex(line=>line.startsWith(":local basePoll "));
    if(neighborsStart<0||neighborsEnd<=neighborsStart)throw new Error("Missing legacy neighbor collector");
    if (pingStart < 0 || pingEnd <= pingStart) throw new Error("Router Agent ping block boundary was not found.");
    lines.splice(pingStart, pingEnd - pingStart);
    lines.splice(neighborsStart,neighborsEnd-neighborsStart);
  }
  return lines;
}

// Narrow canonical-v7 fixes only. The separately used v6/reference source is
// preserved; source-boundary checks stop installation if its contract changes.
function canonicalMonitorSource(endpoint:string,token:string):string {
 const base=buildMikrotikTelemetrySource(endpoint.replace(/\$/g,()=>"\\$"),token,"7");
 const stamp=':local stamp ($isoDate . "T" . $t . "+06:00")';
 const lines=base.split("\n");
 const snapshots=lines.filter(line=>line.startsWith(":local meta (")&&line.includes("router_snapshot"));
 if(lines.filter(line=>line===stamp).length!==1||snapshots.length!==1)throw Error("Canonical telemetry source boundary changed.");
 // /system clock get gmt-offset returns seconds, including active DST.
 // Accept signed values and the unsigned 32-bit representation defensively.
 const clock=String.raw`:local gmtOffset [/system clock get gmt-offset]
:if ([:typeof $gmtOffset]!="num") do={ :log warning "JOS ERP telemetry_clock_offset_invalid"; :return "" }
:if (($gmtOffset>2147483647) && ($gmtOffset<=4294967295)) do={ :set gmtOffset ($gmtOffset-4294967296) }
:if (($gmtOffset < -50400) || ($gmtOffset>50400) || (($gmtOffset%60)!=0)) do={ :log warning "JOS ERP telemetry_clock_offset_invalid"; :return "" }
:local gmtSign "+"
:if ($gmtOffset<0) do={ :set gmtSign "-"; :set gmtOffset (0-$gmtOffset) }
:local gmtHours [:tostr ($gmtOffset/3600)]
:local gmtMinutes [:tostr (($gmtOffset%3600)/60)]
:if ([:len $gmtHours]=1) do={ :set gmtHours ("0" . $gmtHours) }
:if ([:len $gmtMinutes]=1) do={ :set gmtMinutes ("0" . $gmtMinutes) }
:local stamp ($isoDate . "T" . $t . $gmtSign . $gmtHours . ":" . $gmtMinutes)`;
 const snapshot=String.raw`:local meta [:serialize to=json value={"event_id"=("meta-" . $eventBase);"event_type"="router_snapshot";timestamp=[:tostr $stamp];identity=[:tostr $identity];"board_name"=[:tostr $board];"routeros_version"=[:tostr $version];uptime=[:tostr $uptime];"cpu_load"=$cpu;"free_memory"=$free;"total_memory"=$total} options=json.no-string-conversion]`;
 const oldTraffic=String.raw`:global jupiterTrafficRx 0
:global jupiterTrafficTx 0
/interface monitor-traffic aggregate once do={ :global jupiterTrafficRx; :global jupiterTrafficTx; :set jupiterTrafficRx $"received-bits-per-second"; :set jupiterTrafficTx $"sent-bits-per-second" }
:local trafficRx [:tonum $jupiterTrafficRx]
:local trafficTx [:tonum $jupiterTrafficTx]
:local trafficEvent ("{\"event_id\":\"traffic-" . $eventBase . "\",\"event_type\":\"traffic_sample\",\"timestamp\":\"" . $stamp . "\",\"interface_name\":\"aggregate\",\"rx_bps\":" . $trafficRx . ",\"tx_bps\":" . $trafficTx . "}")
/tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$trafficEvent check-certificate=yes output=none`;
 if(base.split(oldTraffic).length!==2)throw Error("Canonical traffic source boundary changed.");
 // Current RouterOS uses rx/tx callback names. Keep a typed pair fallback for
 // older v7 output, but never turn an absent sample into zero or invalid JSON.
 const traffic=String.raw`:global jupiterTrafficRx ""
:global jupiterTrafficTx ""
:onerror trafficReadError in={
 /interface monitor-traffic aggregate once do={
  :global jupiterTrafficRx
  :global jupiterTrafficTx
  :local sampleRx $"rx-bits-per-second"
  :local sampleTx $"tx-bits-per-second"
  :if (([:typeof $sampleRx]!="num") || ([:typeof $sampleTx]!="num")) do={
   :set sampleRx $"received-bits-per-second"
   :set sampleTx $"sent-bits-per-second"
  }
  :set jupiterTrafficRx $sampleRx
  :set jupiterTrafficTx $sampleTx
 }
} do={ :set jupiterTrafficRx ""; :set jupiterTrafficTx "" }
:local trafficRx $jupiterTrafficRx
:local trafficTx $jupiterTrafficTx
:local trafficValid false
:if (([:typeof $trafficRx]="num") && ([:typeof $trafficTx]="num")) do={
 :if (($trafficRx>=0) && ($trafficTx>=0) && ($trafficRx<=1000000000000) && ($trafficTx<=1000000000000)) do={ :set trafficValid true }
}
:if ($trafficValid=true) do={
 :local trafficEvent [:serialize to=json value={"event_id"=("traffic-" . $eventBase);"event_type"="traffic_sample";timestamp=[:tostr $stamp];"interface_name"="aggregate";"rx_bps"=$trafficRx;"tx_bps"=$trafficTx} options=json.no-string-conversion]
 :onerror trafficPostError in={ /tool fetch url=$endpoint mode=https http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)") http-data=$trafficEvent check-certificate=yes output=none } do={ :log warning "JOS ERP traffic_upload_unavailable" }
} else={ :log warning "JOS ERP traffic_sample_unavailable" }`;
 let canonical=lines.map(line=>line===stamp?clock:line===snapshots[0]?snapshot:line).join("\n").replace(oldTraffic,traffic);
 // The shared v6/reference source stays unchanged. Only the canonical v7
 // monitor inserts each IPAM row as an array element rather than merging keys.
 for(const [name,expected] of Object.entries({peers:1,leases:1,sessions:1,nets:2,queues:1,rules:1})){
  const append=new RegExp(':set '+name+' \\(\\$'+name+',(\\{[^\\n}]*\\})\\)','g');
  let count=0;
  canonical=canonical.replace(append,(_match,row:string)=>{
   count++;
   return ':set ($'+name+'->[:len $'+name+']) '+row;
  });
  if(count!==expected)throw Error("Canonical telemetry row boundary changed.");
 }
 return canonical.replace(/:return(?=[ \t]*(?:[;}\r\n]|$))/g,':return ""');
}

function buildMikrotikTelemetryInstallerBlock(token: string, origin: string, routerId: number, controlToken:string): string {
  if (!/^(?:josmt_)?[0-9a-f]{64}$/.test(token)) throw new Error("The telemetry key format is invalid.");
  if (!Number.isSafeInteger(routerId) || routerId < 1) throw new Error("A linked telemetry router is required for the two-script installer.");
  const trusted=installerOrigin(origin),endpoint=trusted+"/api/network-ingest/"+routerId;
  const collector=[":local api "+routerOsString(trusted+"/api/mikrotik/agent"),":local controlToken "+routerOsString(controlToken),
    ':local headers ("Authorization: Bearer " . $controlToken . ",Content-Type: application/json")',':if ($collectDiscovery) do={',...discoveryLines(),'}'];
  const monitorSource = canonicalMonitorSource(endpoint,token)+"\n"+collector.join("\n");
  const sourceBlock = installerSource(monitorSource);
  return [
    "{",
    '  :local scriptName "jos-erp-telemetry-heartbeat";',
    '  :local schedulerName "jos-erp-telemetry-heartbeat";',
    '  :local replacementToken "' + token + '";',
    '  :local expectedEndpoint '+routerOsString(':local endpoint '+routerOsString(endpoint))+';',
    '  :if (([:len $replacementToken]!=64) && (([:len $replacementToken]!=70) || ([:pick $replacementToken 0 6]!="josmt_"))) do={:error "Invalid telemetry key; no telemetry changes made"};',
    sourceBlock,
    '  :local scriptIds [/system script find where name=$scriptName];',
    '  :local schedulerIds [/system scheduler find where name=$schedulerName];',
    '  :if ([:len $scriptIds]>1) do={:error "More than one telemetry script found; no changes made"};',
    '  :if ([:len $schedulerIds]>1) do={:error "More than one telemetry scheduler found; no changes made"};',
    '  :if (([:len $scriptIds]=0) && ([:len $schedulerIds]>0)) do={:error "Telemetry scheduler exists without its script; no changes made"};',
    '  :if ([:len $schedulerIds]=1) do={',
    '    :local existingEvent [/system scheduler get [:pick $schedulerIds 0] on-event];',
    '    :if ($existingEvent!="/system script run jos-erp-telemetry-heartbeat") do={:error "Telemetry scheduler name is used by another task; no changes made"};',
    '  }',
    '  :if ([:len $scriptIds]=1) do={',
    '    :local scriptId [:pick $scriptIds 0];',
    '    :local oldSource [/system script get $scriptId source];',
    '    :if (([:typeof [:find $oldSource "jupiterbd-erp-pppoe-agent"]]="num") || ([:typeof [:find $oldSource "/api/mikrotik/pppoe-agents/"]]="num") || ([:typeof [:find $oldSource "/system script run JOS-ERP"]]="num") || ([:typeof [:find $oldSource "/system script run \\\"JOS-ERP\\\""]]="num")) do={:error "Existing telemetry source contains a legacy PPPoE hook; review migration before replacing it"};',
    '    :if ([:typeof [:find $oldSource $expectedEndpoint]]="nil") do={:error "Existing telemetry endpoint did not match the linked router; no changes made"};',
    '    :if (([:typeof [:find $oldSource "router_snapshot"]]="nil") || ([:typeof [:find $oldSource "ping_sample"]]="nil") || ([:typeof [:find $oldSource ":local token "]]="nil")) do={:error "Existing telemetry script source did not match; no changes made"};',
    '    :local markerPos [:find $oldSource ":local token "];',
    '    :local secondMarkerPos [:find $oldSource ":local token " ($markerPos+[:len ":local token "])];',
    '    :if ([:typeof $secondMarkerPos]!="nil") do={:error "Multiple telemetry token declarations found; no changes made"};',
    '    :local oldPolicy [/system script get $scriptId policy];',
    '    :onerror upgradeTelemetryError in={',
    '      /system script set $scriptId policy=ftp,read,test source=$newSource;',
    '    } do={',
    '      /system script set $scriptId policy=$oldPolicy source=$oldSource;',
    '      :error ("Telemetry source upgrade failed; previous source restored: " . $upgradeTelemetryError);',
    '    };',
    '    :local installedSource [/system script get $scriptId source];',
    '    :if (([:typeof [:find $installedSource $expectedEndpoint]]="nil") || ([:typeof [:find $installedSource "ping_sample"]]="nil") || ([:typeof [:find $installedSource "router_snapshot"]]="nil")) do={',
    '      /system script set $scriptId policy=$oldPolicy source=$oldSource;',
    '      :error "Telemetry source verification failed; previous source restored";',
    '    }',
    '    :put "Updated read-only telemetry script; its current scheduler interval and start time remain unchanged.";',
    '  } else={',
    '    /system script add name=$scriptName policy=ftp,read,test source=$newSource;',
    '    :put "Added the read-only telemetry script.";',
    '  }',
    '  :if ([:len $schedulerIds]=0) do={',
    '    /system scheduler add name=$schedulerName interval=30s start-time=startup on-event="/system script run jos-erp-telemetry-heartbeat" policy=ftp,read,test;',
    '    :put "Added the read-only telemetry scheduler at 30 seconds.";',
    '  } else={ :put "Existing telemetry scheduler was left in place." }',
    "}",
  ].join("\n");
}

export function buildMikrotikRouterAgentInstaller(token: string, origin: string, telemetryRouterId?: number | null, part: "both"|"monitor"|"pppoe"="both", monitorToken:string=token, inventoryRouterId?:number): string {
  if (!/^josmt_[0-9a-f]{64}$/.test(token)) throw new Error("The staged key format is invalid.");
  if (!Number.isSafeInteger(inventoryRouterId) || Number(inventoryRouterId)<1) throw new Error("An authenticated inventory router ID is required.");
  const api=installerOrigin(origin)+"/api/mikrotik/agent";
  const credentialCheck=installerOrigin(origin)+"/api/mikrotik/install/"+inventoryRouterId+"?part=pppoe&snmp=0";

  const monitorRouterId = telemetryRouterId == null ? null : Number(telemetryRouterId);
  if (monitorRouterId !== null && (!Number.isSafeInteger(monitorRouterId) || monitorRouterId < 1)) throw new Error("A valid linked telemetry router is required.");
  const source = routerAgentSourceLines(token, api, monitorRouterId === null).join("\n");
  const sourceBlock = installerSource(source);
  const agentInstaller = [
    "{",
    '  :local scriptName "jos-erp-router-agent";',
    '  :local schedulerName "jos-erp-router-agent";',
    '  :local replacementToken "' + token + '";',
    '  :local expectedApiDeclaration '+routerOsString(':local api '+routerOsString(api))+';',
    '  :local credentialCheck '+routerOsString(credentialCheck)+';',
    '  :if ([:len $replacementToken] != 70) do={:error "Invalid staged token; no changes made"};',
    '  :if ([:pick $replacementToken 0 6] != "josmt_") do={:error "Invalid Router Agent token; no changes made"};',
    sourceBlock,
    '  :local scriptIds [/system script find where name=$scriptName];',
    '  :local schedulerIds [/system scheduler find where name=$schedulerName];',
    '  :if ([:len $scriptIds]>1) do={:error "More than one Router Agent script found; no changes made"};',
    '  :if ([:len $schedulerIds]>1) do={:error "More than one Router Agent scheduler found; no changes made"};',
    '  :if (([:len $scriptIds]=0) && ([:len $schedulerIds]>0)) do={:error "Router Agent scheduler exists without its script; no changes made"};',
    '  :if ([:len $schedulerIds]=1) do={',
    '    :local existingEvent [/system scheduler get [:pick $schedulerIds 0] on-event];',
    '    :if ($existingEvent!="/system script run jos-erp-router-agent") do={:error "Router Agent scheduler name is used by another task; no changes made"};',
    '  }',
    '  :if ([:len $scriptIds]=1) do={',
    '    :local scriptId [:pick $scriptIds 0];',
    '    :local oldSource [/system script get $scriptId source];',
    '    :if ([:typeof [:find $oldSource $expectedApiDeclaration]] = "nil") do={:error "Existing Router Agent script endpoint did not match this installation; no changes made"};',
    '    :if (([:typeof [:find $oldSource "agent_version"]]="nil") || ([:typeof [:find $oldSource "active_sessions"]]="nil") || ([:typeof [:find $oldSource "/poll"]]="nil")) do={:error "Existing Router Agent does not match the supported 1.17+ source; no changes made"};',
    '    :local marker ":local token ";',
    '    :local markerPos [:find $oldSource $marker];',
    '    :if ([:typeof $markerPos]="nil") do={:error "Existing Router Agent token declaration was not found; no changes made"};',
    ':local secondMarkerPos [:find $oldSource $marker ($markerPos+[:len $marker])];',
    ':if ([:typeof $secondMarkerPos]!="nil") do={:error "Multiple Router Agent token declarations found; no changes made"};',
    '    :local tokenStart ($markerPos+[:len $marker]+1);',
    '    :if ([:pick $oldSource ($markerPos+[:len $marker]) $tokenStart] != "\\"") do={:error "Existing Router Agent token is not quoted; no changes made"};',
    '    :local tokenEnd [:find $oldSource "\\\"" $tokenStart];',
    '    :if ([:typeof $tokenEnd]="nil") do={:error "Existing Router Agent token closing quote was not found; no changes made"};',
    '    :local oldToken [:pick $oldSource $tokenStart $tokenEnd];',
    '    :if (([:len $oldToken]!=70) || ([:pick $oldToken 0 6]!="josmt_")) do={:error "Existing Router Agent token format did not match; no changes made"};',
    '    :onerror ownershipError in={',
    '      /tool fetch url=$credentialCheck http-method=get http-header-field=("Authorization: Bearer " . $oldToken) check-certificate=yes http-max-redirect-count=0 output=none;',
    '    } do={ :error "Existing Router Agent credential is not authorized for this router and installation, or its verification endpoint is unavailable; no changes made" };',
    '    :onerror upgradeError in={',
    '      /system script set $scriptId source=$newSource;',
    '    } do={',
    '      /system script set $scriptId source=$oldSource;',
    '      :error ("Router Agent upgrade failed; previous script restored: " . $upgradeError);',
    '    };',
    '    :local installedSource [/system script get $scriptId source];',
    '    :if (([:typeof [:find $installedSource "1.24"]]="nil") || ([:typeof [:find $installedSource "/poll"]]="nil") || ([:typeof [:find $installedSource "accounting_due"]]="nil") || ([:typeof [:find $installedSource "/ack"]]="nil")) do={',
    '      /system script set $scriptId source=$oldSource;',
    '      :error "Agent source verification failed; original script restored";',
    '    };',
    '    :put "Router Agent updated to 1.24. Existing scheduler and other scripts unchanged.";',
    '  } else={',
    '    /system script add name=$scriptName policy=ftp,read,write,test,password source=$newSource;',
    '    :put "Added the separate Router Agent script; existing scripts were not changed.";',
    '  }',
    '  :if ([:len $schedulerIds]=0) do={',
    '    /system scheduler add name=$schedulerName interval=15s start-time=startup on-event="/system script run jos-erp-router-agent" policy=ftp,read,write,test,password;',
    '    :put "Added the Router Agent scheduler; existing schedulers were not changed.";',
    '  } else={',
    '    :put "Existing Router Agent scheduler was left unchanged.";',
    '  }',
    "}",
  ].join("\n");
  const controlPreflight=pppoeWriterPreflight();
  if (part==="pppoe" || monitorRouterId === null) return controlPreflight + "\n\n" + agentInstaller;
  const telemetryInstaller = buildMikrotikTelemetryInstallerBlock(monitorToken, origin, monitorRouterId, token);
  if(part==="monitor")return telemetryInstaller;
  return controlPreflight + "\n\n" + combinedCanonicalInstaller(telemetryInstaller,agentInstaller);
}


// Owner-frozen v7 template planning. The legacy installer above remains
// byte-for-byte unchanged. Never inject real credentials into review output.
export const frozenV7SyncIntervals=[10,15,20,30] as const;
export type FrozenV7Interval=typeof frozenV7SyncIntervals[number];
export type FrozenV7Mode="agent"|"hybrid";
export type FrozenV7Brand={organizationName?:string|null;brandShortName?:string|null;customPrefix?:string|null};
const validV7Slug=(value:string)=>/^[a-z][a-z0-9-]{0,31}$/.test(value)&&!value.endsWith("-")&&!value.includes("--");
export function resolveV7ScriptSlug(brand:FrozenV7Brand):string{
 const explicit=brand.customPrefix?.trim()||"";
 if(explicit){
  const candidate=explicit.toLowerCase();
  if(!validV7Slug(candidate))throw Error("Invalid configured RouterOS script prefix");
  return candidate;
 }
 for(const raw of [brand.brandShortName,brand.organizationName]){
  if(typeof raw!=="string"||raw.length>500)continue;
  // Select an entire safe ASCII word, not a fragment of a Unicode name.
  for(const word of raw.trim().split(/\s+/u)){
   const candidate=word.toLowerCase();
   if(validV7Slug(candidate))return candidate;
  }
 }
 return "isp";
}
export function frozenV7ScriptNames(slug:string){
 if(!validV7Slug(slug))throw Error("Invalid RouterOS script prefix");
 return {pppoe:slug+"-erp-pppoe-sync",monitor:slug+"-erp-monitor-readonly"};
}
export function frozenV7Review(policyText:string,brand:FrozenV7Brand,mode:FrozenV7Mode,interval:FrozenV7Interval){
 if(mode!=="agent"&&mode!=="hybrid")throw Error("Frozen v7 templates are limited to Agent/Hybrid review");
 if(!(frozenV7SyncIntervals as readonly number[]).includes(interval))throw Error("Unsupported RouterOS synchronization interval");
 const slug=resolveV7ScriptSlug(brand),names=frozenV7ScriptNames(slug);
 const fence=String.fromCharCode(96).repeat(3);
 const pattern=new RegExp("^"+fence+"routeros\\s*\\r?\\n([\\s\\S]*?)\\r?\\n"+fence+"\\s*$","gm");
 const blocks=Array.from(policyText.matchAll(pattern),m=>m[1]);
 if(blocks.length!==2)throw Error("Expected exactly two owner-frozen RouterOS source templates");
 const specs=[
  {kind:"pppoe" as const,suffix:"-erp-pppoe-sync",intervalKey:"SYNC_INTERVAL",policy:"read,write,test"},
  {kind:"monitor" as const,suffix:"-erp-monitor-readonly",intervalKey:"MONITOR_INTERVAL",policy:"read,test"}
 ];
 const templates=specs.map((spec,i)=>{
  const source=blocks[i],placeholder="{{ISP_SLUG}}"+spec.suffix;
  const keys=Array.from(new Set(Array.from(source.matchAll(/\{\{([A-Z_]+)\}\}/g),m=>m[1]))).sort();
  const expected=["ISP_SLUG","EXPECTED_SERIAL","ERP_BASE_URL","ROUTER_ID","AGENT_TOKEN",spec.intervalKey].sort();
  if(JSON.stringify(keys)!==JSON.stringify(expected)||source.split(':local scriptName "'+placeholder+'";').length!==2||
     !source.includes("policy="+spec.policy)||!source.includes("check-certificate=yes"))throw Error("Frozen RouterOS source contract changed");
  // Preserve all owner-frozen escapes, syntax and business behavior. Only
  // substitute nonsecret validated preview fields; never return an installable
  // script or replace existing names/schedulers automatically.
  return {kind:spec.kind,name:names[spec.kind],schedulerName:names[spec.kind],policy:spec.policy,
   source:source.replaceAll("{{ISP_SLUG}}",slug).replaceAll("{{"+spec.intervalKey+"}}",String(interval)+"s")};
 });
 return {slug,mode,interval,templates,installAllowed:false as const};
}
export type FrozenV7Review=ReturnType<typeof frozenV7Review>;
