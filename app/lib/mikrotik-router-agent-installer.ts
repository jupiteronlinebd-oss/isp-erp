import { buildMikrotikTelemetrySource } from "./mikrotik-telemetry-source";

// Application-side safety bound; not a claim about every RouterOS version's time range.
export const MAX_INSTALL_INTERVAL_SECONDS = 2147483647;
export const DEFAULT_PPPOE_INSTALL_SECONDS = 15;
export const DEFAULT_MONITOR_INSTALL_SECONDS = 45;
export function validInstallSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_INSTALL_INTERVAL_SECONDS;
}
export function parseInstallSeconds(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const seconds = Number(value);
  return validInstallSeconds(seconds) ? seconds : undefined;
}
export type RouterAgentInstallOptions = {
  pppoeSeconds?: number;
  monitorSeconds?: number;
  updateExistingIntervals?: boolean;
  brandName?: string;
};
export function getRouterAgentScriptNames(brandName?: string) {
  const brand=brandName?.trim();
  if(!brand)return {pppoe:"jos-erp-router-agent",monitor:"jos-erp-telemetry-heartbeat",installer:"jos-erp-installer.rsc"};
  // RouterOS names and filenames are restricted to a safe ASCII slug. Keep
  // Unicode-only brands distinct with a deterministic non-secret suffix.
  let hash=2166136261;
  for(const ch of brand)hash=Math.imul(hash^ch.codePointAt(0)!,16777619);
  const slug=brand.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase()
    .replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,38).replace(/-+$/g,"")
    ||"isp-"+(hash>>>0).toString(16).padStart(8,"0");
  return {pppoe:slug+"-pppoe",monitor:slug+"-monitor",installer:slug+"-installer.rsc"};
}
function ownedScriptMarker(origin: string, routerId: number, role: "pppoe"|"monitor") {
  return "erp-managed:"+encodeURIComponent(new URL(origin).origin)+":"+routerId+":"+role;
}
// Only exact names or our exact non-secret ownership marker are candidates.
// Never remove or overwrite an ambiguous script/scheduler. Legacy installs
// retain their exact names and references; rebranding must not create a second job.
function scriptNames(desired:string,legacy:string,marker?:string):string[] {
  if(!marker)return ['  :local scriptName "'+legacy+'";','  :local schedulerName "'+legacy+'";'];
  return [
    '  :local desiredName "'+desired+'";',
    '  :local legacyName "'+legacy+'";',
    '  :local ownerMarker "'+marker+'";',
    '  :local scriptName $desiredName;',
    '  :local matchedScripts [:toarray ""];',
    '  :foreach candidate in=[/system script find] do={',
    '    :local candidateName [/system script get $candidate name];',
    '    :local candidateOwner [/system script get $candidate comment];',
    '    :if (($candidateName=$desiredName) || ($candidateName=$legacyName) || ($candidateOwner=$ownerMarker)) do={',
    '      :if (($candidateName!=$legacyName) && ($candidateOwner!=$ownerMarker)) do={:error "Script name is occupied by an unverified owner; no changes made"};',
    '      :if (($candidateName=$legacyName) && ([:pick $candidateOwner 0 12]="erp-managed:") && ($candidateOwner!=$ownerMarker)) do={:error "Legacy script belongs to another ERP registration; no changes made"};',
    '      :set matchedScripts ($matchedScripts,$candidate);',
    '    }',
    '  }',
    '  :if ([:len $matchedScripts]>1) do={:error "Ambiguous ERP scripts; no changes made"};',
    '  :if ([:len $matchedScripts]=1) do={ :set scriptName [/system script get [:pick $matchedScripts 0] name] }',
    '  :local schedulerName $scriptName;',
    '  :if (($scriptName!=$desiredName) && ([:len [/system scheduler find where name=$desiredName]]>0)) do={:error "Branded scheduler name is already occupied; no changes made"};',
    '  :if (($scriptName!=$legacyName) && ([:len [/system scheduler find where name=$legacyName]]>0)) do={:error "Legacy scheduler name is already occupied; no changes made"};',
    '  :if ($scriptName!=$desiredName) do={ :put "Reusing the verified existing script name to preserve references and prevent duplicates." }',
    '  :local expectedEvent ("/system script run " . $scriptName);',
    '  :foreach scheduled in=[/system scheduler find] do={',
    '    :local event [/system scheduler get $scheduled on-event];',
    '    :if (($event=$expectedEvent) || ($event=$scriptName) || ($event=("/system/script/run " . $scriptName))) do={',
    '      :if ([/system scheduler get $scheduled name]!=$schedulerName) do={:error "Another scheduler references this script; no changes made"};',
    '    }',
    '  }',
  ];
}
function useCurrentJobName(source:string,legacy:string,marker?:string) {
  if(!marker)return source;
  const guard=':if ([:len [/system script job find where script="'+legacy+'"]] > 1) do={ :return }';
  if(!source.includes(guard))throw Error("Router script execution guard was not found.");
  return source.replace(guard,':if ([/system script job print count-only as-value where script=[:jobname]] > 1) do={ :return }');
}
function selectedInterval(value: number | undefined, fallback: number): number {
  const result = value === undefined ? fallback : value;
  if (!validInstallSeconds(result)) throw new Error("Unsupported scheduler interval.");
  return result;
}
// A zero interval alone runs once at boot in RouterOS. Disable the scheduler
// explicitly for manual-only mode. Positive values enable automatic polling
// only on a new schedule or when the operator opted in to modifying it.
function scheduleFields(seconds: number): string {
  return "interval="+seconds+"s disabled="+(seconds===0?"yes":"no");
}
function intervalPreflight(seconds: number): string {
  return '  :if ([:typeof [:totime "'+seconds+'s"]]!="time") do={:error "RouterOS does not accept this interval; no changes made"};';
}

// Quote the program once for both add and upgrade. Escape RouterOS variable interpolation.
function installerSource(source:string):string {
  const lines=source.split("\n").map((line,i,all)=>
    JSON.stringify(i+1===all.length?line:line+"\n").replace(/\$/g,()=>"\\$"));
  return "  :local newSource ("+lines.join(" . \\\n    ")+");\n  :local checkedProgram [:parse $newSource];";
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
    '          :set discovered ($discovered,{source="lldp_mndp";address=[:tostr ($peer->"address")];mac=[:tostr ($peer->"mac-address")];identity=[:tostr ($peer->"identity")];platform=[:tostr ($peer->"platform")];interface=[:tostr ($peer->"interface")]})',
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
    '            :set discovered ($discovered,{source="arp";address=[:tostr ($arp->"address")];mac=$hw;identity="";platform="";interface=[:tostr ($arp->"interface")]})',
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
    '        :set pppoeBridgeRows ($pppoeBridgeRows,{pppoe_username=$pppName;caller_id_mac=$callerMac;bridge_interface=$bridgeInterface;vlan_id=$vlanId})',
    '      }',
    '  }',
    '  :set jbdBridgeOffset $end',
    '} do={ :log warning "Optional PPPoE bridge mapping read unavailable" }',
    ':local discoveryBody [:serialize to=json value={records=$discovered;pppoe_bridge=$pppoeBridgeRows} options=json.no-string-conversion]',
    '    :if ([:len $discoveryBody]<60000) do={',
    '      :onerror discoveryPostError in={ /tool fetch url=($api . "/discovery") http-method=post http-header-field=$headers http-data=$discoveryBody output=none check-certificate=yes } do={ :log warning ("Optional discovery upload failed: " . $discoveryPostError) }',
    '    }',
    '  }',
    '} do={ :log warning ("Optional Router Agent discovery block skipped: " . $optionalDiscoveryError) }',
  ];
}

function routerAgentSourceLines(token: string, api: string, includePing: boolean): string[] {
  const lines = [
    ':if ([:len [/system script job find where script="jos-erp-router-agent"]] > 1) do={ :return }',
    ':local token "' + token + '"',
    ':local api "' + api + '"',
    ':local headers ("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)")',
    ':local profileRows [/ppp profile print as-value proplist=name,rate-limit,local-address,remote-address]',
    ':local profileJson [:serialize to=json value=$profileRows options=json.no-string-conversion]',
    ':local activeRows [:toarray ""]',
    ':foreach activeId in=[/ppp active find] do={',
    '  :local activeName [/ppp active get $activeId name]',
    '  :local activeService [/ppp active get $activeId service]',
    '  :if ($activeService="pppoe") do={ :set activeRows ($activeRows,$activeName) }',
    '}',
    ':local activeJson [:serialize to=json value=$activeRows options=json.no-string-conversion]',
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
    '      :set oltNeighbors ($oltNeighbors,{address=$ip;mac=$hw;identity=$name;interface=$port;platform=$platform})',
    '      :set candidateCount ($candidateCount+1)',
    '    }',
    '  }',
    '} do={ :log warning "Optional JOS ERP OLT neighbor read unavailable" }',
    '}',
    ':local oltNeighborsJson [:serialize to=json value=$oltNeighbors options=json.no-string-conversion]',
    ':local pollBody ("{\\"agent_version\\":\\"1.22\\",\\"ipam_binding_version\\":1,\\"profiles\\":" . $profileJson . ",\\"active_sessions\\":" . $activeJson . ",\\"olt_neighbors\\":" . $oltNeighborsJson . "}")',
    // RouterOS Fetch is limited to 64 KiB. Drop optional neighbor/profile
    // data BEFORE dropping the complete active PPPoE client snapshot. Sending a
    // partial active list would incorrectly mark missing users offline.
    ':if ([:len $pollBody] > 60000) do={',
    '  :set pollBody ("{\\"agent_version\\":\\"1.22\\",\\"ipam_binding_version\\":1,\\"profiles\\":" . $profileJson . ",\\"active_sessions\\":" . $activeJson . "}")',
    '  :if ([:len $pollBody] > 60000) do={',
    '    :set pollBody ("{\\"agent_version\\":\\"1.22\\",\\"ipam_binding_version\\":1,\\"active_sessions\\":" . $activeJson . "}")',
    '    :if ([:len $pollBody] > 60000) do={',
    '      :log warning "JOS ERP Router Agent active session list exceeds safe request size; sending heartbeat only. No client offline state inferred."',
    '      :set pollBody "{\\"agent_version\\":\\"1.22\\",\\"ipam_binding_version\\":1}"',
    '    }',
    '  }',
    '}',
    ':local pollResult',
    ':onerror pollError in={ :set pollResult [/tool fetch url=($api . "/poll") http-method=post http-header-field=$headers http-data=$pollBody output=user as-value check-certificate=yes] } do={ :log error ("JOS ERP Router Agent poll failed: " . $pollError); :return }',
    ':local response',
    ':onerror decodeError in={ :set response [:deserialize from=json value=($pollResult->"data")] } do={ :log error ("JOS ERP Router Agent response decode failed: " . $decodeError); :return }',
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
    '        :set pingRows ($pingRows,{event_id=$pingEventId;target_key=$targetKey;target_label=$targetName;target_address=$targetAddress;status=$pingStatus;packet_loss=$pingLoss;sent=3;received=$pingReceived})',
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
    '  :local result {id=$commandId;control_version=$controlVersion;success=false;username=$username;profile=$profile;profile_synced=false;profile_warning="";enabled=false;online=false;error="not applied"}',
    '  :onerror commandError in={',
    '    :local disabled "yes"',
    '    :if ([:len $service]=0) do={ :set service "pppoe" }',
    '    :if ($enabled=true) do={ :set disabled "no" }',
    '    :local secretIds [/ppp secret find where name=$username]',
    '    :if ([:len $secretIds]>1) do={ :error "Multiple PPP secrets match this username; resolve duplicates before syncing" }',
    '    :if ([:len $secretIds]=0) do={',
    '      :if ([:len $password]=0) do={ :error "Secret is missing on router and ERP password is empty" }',
    '      :if ([:len $profile]=0) do={ :error "A MikroTik PPPoE profile is required to create a new secret" }',
    '      /ppp secret add name=$username password=$password service=$service profile=$profile disabled=$disabled',
    '    } else={',
    '      :local secretId [:pick $secretIds 0]',
    '      :local oldProfile [/ppp secret get $secretId profile]',
    '      :local oldService [/ppp secret get $secretId service]',
    '      :local oldDisabled [/ppp secret get $secretId disabled]',
    '      :if (($forcePassword=true) && ([:len $password]>0)) do={ /ppp secret set $secretId password=$password }',
    '      :if (([:len $profile]>0) && ($oldProfile!=$profile)) do={',
    '        :onerror profileError in={ /ppp secret set $secretId profile=$profile } do={',
    '          :set profileSynced false',
    '          :set profileWarning ("Profile update failed: " . $profileError)',
    '        }',
    '      }',
    '      :if (($oldService!=$service) || ($oldDisabled!=$disabled)) do={ /ppp secret set $secretId service=$service disabled=$disabled }',
    '      :local currentProfile [/ppp secret get $secretId profile]',
    '      :if (($oldProfile!=$currentProfile) || ($oldService!=$service) || ($enabled=false)) do={',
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
    '    :set result {id=$commandId;control_version=$controlVersion;success=true;username=$username;service=$finalService;profile=$finalProfile;profile_synced=$profileSynced;profile_warning=$profileWarning;enabled=$finalEnabled;online=([:len $finalActive]>0);error=""}',
    '  } do={ :set result {id=$commandId;control_version=$controlVersion;success=false;username=$username;profile=$profile;profile_synced=$profileSynced;profile_warning=$profileWarning;enabled=false;online=false;error=$commandError} }',
    '  :set results ($results,$result)',
    '}',
    ':if ([:len $results]>0) do={',
    '  :local resultsJson [:serialize to=json value=$results options=json.no-string-conversion]',
    '  :local ackBody ("{\\"results\\":" . $resultsJson . "}")',
    '  :onerror ackError in={ /tool fetch url=($api . "/ack") http-method=post http-header-field=$headers http-data=$ackBody output=none check-certificate=yes; :log info "JOS ERP Router Agent command acknowledgement sent" } do={ :log error ("JOS ERP Router Agent acknowledgement failed: " . $ackError) }',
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
  :local responseBody [:serialize to=json value={ipam_binding=$ack} options=json.no-string-conversion]
  /tool fetch url=($api . "/ack") http-method=post http-header-field=$headers http-data=$responseBody output=none check-certificate=yes
 } do={ :log warning "ERP fixed IP acknowledgement unavailable" }
}`,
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
    '          :local usernameJson [:serialize to=json value=$username]',
    '          :local sessionIdJson [:serialize to=json value=$sessionId]',
    '          :local callerIdJson [:serialize to=json value=[:tostr ($row->"caller-id")]]',
    '          :local remoteIpJson [:serialize to=json value=[:tostr ($row->"address")]]',
    '          :local ipv6PrefixJson [:serialize to=json value=[:tostr ($ipv6PrefixByUser->$username)]]',
    '          :local ipv6AddressJson [:serialize to=json value=[:tostr ($ipv6AddressByUser->$username)]]',
    '          :local sessionUptimeJson [:serialize to=json value=[:tostr ($row->"uptime")]]',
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
    '        :local eventIdJson [:serialize to=json value=$eventId]',
    '        :local sampleTimeJson [:serialize to=json value=$sampleTime]',
    '        :local payload ("{\\"event_id\\":" . $eventIdJson . ",\\"timestamp\\":" . $sampleTimeJson . ",\\"records\\":" . $batchJson . "}")',
    '        :onerror accountingError in={ /tool fetch url=$accountingUrl http-method=post http-header-field=$headers http-data=$payload output=none check-certificate=yes } do={ :log error ("JOS ERP usage upload failed: " . $accountingError); :return }',
    '        :set batchJson "["',
    '        :set batchCount 0',
    '        :set batchNo ($batchNo+1)',
    '      }',
    '    }',
    '    :if ($batchCount>0) do={',
    '      :set batchJson ($batchJson . "]")',
    '      :local eventId ("agent-u-" . $sampleTime . "-" . $batchNo)',
    '      :local eventIdJson [:serialize to=json value=$eventId]',
    '      :local sampleTimeJson [:serialize to=json value=$sampleTime]',
    '      :local payload ("{\\"event_id\\":" . $eventIdJson . ",\\"timestamp\\":" . $sampleTimeJson . ",\\"records\\":" . $batchJson . "}")',
    '      :onerror accountingError in={ /tool fetch url=$accountingUrl http-method=post http-header-field=$headers http-data=$payload output=none check-certificate=yes } do={ :log error ("JOS ERP usage upload failed: " . $accountingError); :return }',
    '    }',
    '    :if ($skippedStats=0) do={',
    '      :local completeId ("agent-u-" . $sampleTime . "-complete")',
    '      :local completeIdJson [:serialize to=json value=$completeId]',
    '      :local completeTimeJson [:serialize to=json value=$sampleTime]',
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
    const neighborsEnd=lines.findIndex(line=>line.startsWith(":local pollBody "));
    if(neighborsStart<0||neighborsEnd<=neighborsStart)throw new Error("Missing legacy neighbor collector");
    if (pingStart < 0 || pingEnd <= pingStart) throw new Error("Router Agent ping block boundary was not found.");
    lines.splice(pingStart, pingEnd - pingStart);
    const minimalPoll=lines.find(line=>line.includes(":set pollBody ")&&line.includes("profiles")&&!line.includes("olt_neighbors"));
    if(!minimalPoll)throw new Error("Missing compact poll payload");
    lines.splice(neighborsStart,neighborsEnd-neighborsStart+1,minimalPoll.trim().replace(":set pollBody",":local pollBody"));
  }
  return lines;
}


const SPLIT_AGENT_VERSION="1.23";
function splitAgentBlocks(token:string,api:string) {
  const legacy=routerAgentSourceLines(token,api,false);
  const commandStart=legacy.indexOf(':local results [:toarray ""]');
  const bindingStart=legacy.findIndex(line=>line.startsWith(':local binding ($response->"ipam_binding")'));
  const accountingStart=legacy.indexOf(':onerror accountingBlockError in={');
  const activeStart=legacy.indexOf(':local activeRows [:toarray ""]');
  const activeEnd=legacy.findIndex(line=>line.startsWith(':local activeJson '));
  const pollStart=legacy.indexOf(':local pollResult');
  const pollEnd=legacy.findIndex(line=>line.startsWith(':onerror decodeError in={'));
  if(commandStart<0||bindingStart<=commandStart||accountingStart<=bindingStart||
    activeStart<0||activeEnd<=activeStart||pollStart<0||pollEnd<=pollStart)
    throw new Error("Existing Router Agent program boundaries were not found.");
  return {headers:legacy.slice(0,4),commands:legacy.slice(commandStart,bindingStart),
    active:legacy.slice(activeStart,activeEnd+1),poll:legacy.slice(pollStart,pollEnd+1),
    accounting:legacy.slice(accountingStart)};
}
function roleBody(role:"pppoe"|"monitor") {
  return JSON.stringify({agent_version:SPLIT_AGENT_VERSION,agent_role:role});
}
function splitPppoeSource(token:string,api:string,profileKey:string):string {
  const b=splitAgentBlocks(token,api),body=roleBody("pppoe");
  // Only PPPoE profiles are read periodically; no per-poll subscriber scan.
  // Each ERP/router has its own non-secret pacing key.
  return [...b.headers,
    ':local pollBody '+JSON.stringify(body),
    ':local profilePollKey '+JSON.stringify(profileKey),
    ':global erpPppoeProfilePoll',
    ':if ([:typeof $erpPppoeProfilePoll]!="array") do={ :set erpPppoeProfilePoll [:toarray ""] }',
    ':local profileNow [/system resource get uptime]',
    ':local profilePrevious ($erpPppoeProfilePoll->$profilePollKey)',
    ':if (([:typeof $profilePrevious]!="time") || ($profileNow<$profilePrevious) || (($profileNow-$profilePrevious)>=5m)) do={',
    '  :set ($erpPppoeProfilePoll->$profilePollKey) $profileNow',
    '  :onerror profileReadError in={',
    '    :local profileRows [/ppp profile print as-value proplist=name,rate-limit,local-address,remote-address]',
    '    :if (([:len $profileRows]>0) && ([:len $profileRows]<=500)) do={',
    '      :local profileJson [:serialize to=json value=$profileRows options=json.no-string-conversion]',
    '      :local profilePollBody ('+JSON.stringify(body.slice(0,-1)+',"profiles":')+' . $profileJson . "}")',
    '      :if ([:len $profilePollBody]<=60000) do={ :set pollBody $profilePollBody }',
    '    }',
    '  } do={ :log warning "ERP PPPoE profile refresh unavailable; command poll continues" }',
    '}',
    ...b.poll,
    ':if ((($response->"success")!=true) || (($response->"agent_role")!="pppoe")) do={ :log error "ERP PPPoE-only protocol not confirmed"; :return }',
    ...b.commands.flatMap(line=>{
      // Explicit ACK role applies only to the split control program.
      if(line.startsWith('  :local ackBody '))
        return ['  :local ackBody ('+JSON.stringify(body.slice(0,-1)+',"results":')+' . $resultsJson . "}")'];
      if(line==='    :if ([:len $service]=0) do={ :set service "pppoe" }')
        return ['    :if ($service!="pppoe") do={ :error "Only PPPoE commands are permitted" }'];
      // A username collision with another PPP service (including service=any)
      // must never change that secret's password, profile, service or state.
      if(line==='      :local oldService [/ppp secret get $secretId service]')
        return [line,'      :if ($oldService!="pppoe") do={ :error "Existing secret is not explicitly PPPoE; no changes made" }'];
      return [line];
    }),
  ].join("\n");
}
function splitMonitorPoll(token:string,api:string):string[] {
  const b=splitAgentBlocks(token,api),body=roleBody("monitor");
  return [
    ':onerror monitorPollError in={',
    ':local pollBody '+JSON.stringify(body),
    ':if ($collectMonitoring) do={',
    ...b.active,
    '  :local activePollBody ('+JSON.stringify(body.slice(0,-1)+',"active_sessions":')+' . $activeJson . "}")',
    '  :if ([:len $activePollBody]<=60000) do={ :set pollBody $activePollBody }',
    '}',
    ...b.poll,
    ':if ((($response->"success")!=true) || (($response->"agent_role")!="monitor")) do={ :log warning "ERP monitoring protocol not confirmed"; :return }',
    ...b.accounting,
    '} do={ :log warning "ERP monitoring poll unavailable" }',
  ];
}

function buildMikrotikTelemetryInstallerBlock(token: string, origin: string, routerId: number, seconds: number, updateExisting: boolean, brandName?:string): string {
  if (!/^josmt_[0-9a-f]{64}$/.test(token)) throw new Error("The staged key format is invalid.");
  if (!Number.isSafeInteger(routerId) || routerId < 1) throw new Error("A linked telemetry router is required for the two-script installer.");
  let parsed: URL;
  try {
    parsed = new URL(origin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("HTTPS origin required.");
  } catch {
    throw new Error("A valid HTTPS ERP origin is required for the telemetry installer.");
  }
  const endpoint = parsed.origin + "/api/network-ingest/" + routerId;
  const collector=[":local api "+JSON.stringify(parsed.origin+"/api/mikrotik/agent"),
    ':local headers ("Authorization: Bearer " . $token . ",Content-Type: application/json,User-Agent: Mozilla/5.0 (MikroTik-RouterOS-7)")',':if ($collectDiscovery) do={',...discoveryLines(),'}',
    ...(brandName?.trim()?splitMonitorPoll(token,parsed.origin+"/api/mikrotik/agent"):[])];
  const names=getRouterAgentScriptNames(brandName);
  const marker=brandName?.trim()?ownedScriptMarker(origin,routerId,"monitor"):undefined;
  const monitorSource = useCurrentJobName(buildMikrotikTelemetrySource(endpoint, token, "7"),"jos-erp-telemetry-heartbeat",marker)+"\n"+collector.join("\n");
  const sourceBlock = installerSource(monitorSource);
  return [
    "{",
    ...scriptNames(names.monitor,"jos-erp-telemetry-heartbeat",marker),
    intervalPreflight(seconds),
    '  :local replacementToken "' + token + '";',
    // Match a complete generated endpoint, not an ID prefix (22 must not match 220).
    '  :local expectedEndpoint ' + JSON.stringify(marker?':local endpoint "'+endpoint+'"':"/api/network-ingest/"+routerId+'"') + ';',
    '  :if ([:len $replacementToken] != 70) do={:error "Invalid Router Agent key; no telemetry changes made"};',
    '  :if ([:pick $replacementToken 0 6] != "josmt_") do={:error "Invalid Router Agent key; no telemetry changes made"};',
    sourceBlock,
    '  :local scriptIds [/system script find where name=$scriptName];',
    '  :local schedulerIds [/system scheduler find where name=$schedulerName];',
    '  :if ([:len $scriptIds]>1) do={:error "More than one telemetry script found; no changes made"};',
    '  :if ([:len $schedulerIds]>1) do={:error "More than one telemetry scheduler found; no changes made"};',
    '  :if (([:len $scriptIds]=0) && ([:len $schedulerIds]>0)) do={:error "Telemetry scheduler exists without its script; no changes made"};',
    '  :if ([:len $schedulerIds]=1) do={',
    '    :local existingEvent [/system scheduler get [:pick $schedulerIds 0] on-event];',
    '    :if ($existingEvent!=("/system script run " . $scriptName)) do={:error "Telemetry scheduler name is used by another task; no changes made"};',
    '  }',
    '  :if ([:len $scriptIds]=1) do={',
    '    :local scriptId [:pick $scriptIds 0];',
    '    :local oldSource [/system script get $scriptId source];',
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
    ...(marker?['    /system script set $scriptId comment=$ownerMarker;']:[]),
    '    :put "Updated read-only telemetry script; its start time remains unchanged. Schedule handled below.";',
    '  } else={',
    '    /system script add name=$scriptName policy=ftp,read,test source=$newSource'+(marker?' comment=$ownerMarker':'')+';',
    '    :put "Added the read-only telemetry script.";',
    '  }',
    '  :if ([:len $schedulerIds]=0) do={',
    '    /system scheduler add name=$schedulerName '+scheduleFields(seconds)+' start-time=startup on-event=("/system script run " . $scriptName) policy=ftp,read,test;',
    '    :put "Added the telemetry scheduler: '+(seconds===0?'manual only (disabled)':seconds+' seconds')+'.";',
    ...(updateExisting ? [
      '  } else={',
      '    /system scheduler set [:pick $schedulerIds 0] '+scheduleFields(seconds)+';',
      '    :put "Updated only the verified telemetry scheduler: '+(seconds===0?'manual only (disabled)':seconds+' seconds, enabled')+'.";',
      '  }',
    ] : ['  } else={ :put "Existing telemetry scheduler was left in place." }']),
    "}",
  ].join("\n");
}

export function buildMikrotikRouterAgentInstaller(token: string, origin: string, telemetryRouterId?: number | null, part: "both"|"monitor"|"pppoe"="both", options: RouterAgentInstallOptions = {}): string {
  if (part !== "both" && part !== "monitor" && part !== "pppoe") throw new Error("Invalid Router Agent installer role.");
  const pppoeSeconds = selectedInterval(options.pppoeSeconds, DEFAULT_PPPOE_INSTALL_SECONDS);
  const monitorSeconds = selectedInterval(options.monitorSeconds, DEFAULT_MONITOR_INSTALL_SECONDS);
  const updateExisting = options.updateExistingIntervals === true;
  if (!/^josmt_[0-9a-f]{64}$/.test(token)) throw new Error("The staged key format is invalid.");
  let api: string;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("HTTPS origin required.");
    api = parsed.origin + "/api/mikrotik/agent";
  } catch {
    throw new Error("A valid HTTPS ERP origin is required for the Router Agent installer.");
  }

  const monitorRouterId = telemetryRouterId == null ? null : Number(telemetryRouterId);
  if (monitorRouterId !== null && (!Number.isSafeInteger(monitorRouterId) || monitorRouterId < 1)) throw new Error("A valid linked telemetry router is required.");
  // Explicit read-only monitor selection must never fall back to a write-capable legacy PPPoE installer.
  if (part === "monitor" && monitorRouterId === null) throw new Error("The monitor installer requires a linked telemetry router.");
  if(options.brandName?.trim()&&monitorRouterId===null)throw new Error("Brand-specific installers require a linked router registration.");
  const names=getRouterAgentScriptNames(options.brandName);
  const marker=options.brandName?.trim()&&monitorRouterId!==null?ownedScriptMarker(origin,monitorRouterId,"pppoe"):undefined;
  const source = useCurrentJobName(marker?splitPppoeSource(token,api,marker):routerAgentSourceLines(token, api, monitorRouterId === null).join("\n"),"jos-erp-router-agent",marker);
  const sourceBlock = installerSource(source);
  const agentInstaller = [
    "{",
    ...scriptNames(names.pppoe,"jos-erp-router-agent",marker),
    intervalPreflight(pppoeSeconds),
    '  :local replacementToken "' + token + '";',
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
    '    :if ($existingEvent!=("/system script run " . $scriptName)) do={:error "Router Agent scheduler name is used by another task; no changes made"};',
    '  }',
    '  :if ([:len $scriptIds]=1) do={',
    '    :local scriptId [:pick $scriptIds 0];',
    '    :local oldSource [/system script get $scriptId source];',
    ...(marker?[
      '    :local expectedAgentEndpoint '+JSON.stringify(':local api "'+api+'"')+';',
      '    :if ([:typeof [:find $oldSource $expectedAgentEndpoint]]="nil") do={:error "Existing Router Agent script endpoint did not match; no changes made"};',
      // A split source carries the router registration in its profile pacing key.
      // A missing/cleared script comment must not permit cross-router replacement.
      '    :local expectedProfileKey '+JSON.stringify(':local profilePollKey "'+marker+'"')+';',
      '    :if (([:typeof [:find $oldSource "agent_role"]]!="nil") && ([:typeof [:find $oldSource $expectedProfileKey]]="nil")) do={:error "Existing split Router Agent belongs to a different or unknown registration; no changes made"};',
    ]:[
      '    :if ([:typeof [:find $oldSource "/api/mikrotik/agent"]] = "nil") do={:error "Existing Router Agent script endpoint did not match; no changes made"};',
    ]),
    '    :if (([:typeof [:find $oldSource "agent_version"]]="nil") || (([:typeof [:find $oldSource "active_sessions"]]="nil") && ([:typeof [:find $oldSource "agent_role"]]="nil")) || ([:typeof [:find $oldSource "/poll"]]="nil") || ([:typeof [:find $oldSource "/ack"]]="nil")) do={:error "Existing Router Agent does not match the supported 1.17+ source; no changes made"};',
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
    '    :onerror upgradeError in={',
    '      /system script set $scriptId source=$newSource;',
    '    } do={',
    '      /system script set $scriptId source=$oldSource;',
    '      :error ("Router Agent upgrade failed; previous script restored: " . $upgradeError);',
    '    };',
    '    :local installedSource [/system script get $scriptId source];',
    ...(marker?[
      '    :if (([:typeof [:find $installedSource "'+SPLIT_AGENT_VERSION+'"]]="nil") || ([:typeof [:find $installedSource "agent_role"]]="nil") || ([:typeof [:find $installedSource "/poll"]]="nil") || ([:typeof [:find $installedSource "/ack"]]="nil") || ([:typeof [:find $installedSource "accounting_due"]]!="nil") || ([:typeof [:find $installedSource "ipam_binding"]]!="nil")) do={',
    ]:['    :if (([:typeof [:find $installedSource "1.22"]]="nil") || ([:typeof [:find $installedSource "/poll"]]="nil") || ([:typeof [:find $installedSource "accounting_due"]]="nil") || ([:typeof [:find $installedSource "/ack"]]="nil")) do={']),
    '      /system script set $scriptId source=$oldSource;',
    '      :error "Agent source verification failed; original script restored";',
    '    };',
    ...(marker?['    /system script set $scriptId comment=$ownerMarker;']:[]),
    ...(marker?['    :put "Router Agent updated to 1.23. Other scripts unchanged; schedule handled below.";']:
      ['    :put "Router Agent updated to 1.22. Other scripts unchanged; schedule handled below.";']),
    '  } else={',
    '    /system script add name=$scriptName policy=ftp,read,write,test,password source=$newSource'+(marker?' comment=$ownerMarker':'')+';',
    '    :put "Added the separate Router Agent script; existing scripts were not changed.";',
    '  }',
    '  :if ([:len $schedulerIds]=0) do={',
    '    /system scheduler add name=$schedulerName '+scheduleFields(pppoeSeconds)+' start-time=startup on-event=("/system script run " . $scriptName) policy=ftp,read,write,test,password;',
    '    :put "Added the Router Agent scheduler: '+(pppoeSeconds===0?'manual only (disabled)':pppoeSeconds+' seconds')+'; other schedulers unchanged.";',
    '  } else={',
    ...(updateExisting ? [
      '    /system scheduler set [:pick $schedulerIds 0] '+scheduleFields(pppoeSeconds)+';',
      '    :put "Updated only the verified Router Agent scheduler: '+(pppoeSeconds===0?'manual only (disabled)':pppoeSeconds+' seconds, enabled')+'.";',
    ] : ['    :put "Existing Router Agent scheduler was left unchanged.";']),
    '  }',
    "}",
  ].join("\n");
  if (part==="pppoe" || monitorRouterId === null) return agentInstaller;
  const telemetryInstaller = buildMikrotikTelemetryInstallerBlock(token, origin, monitorRouterId, monitorSeconds, updateExisting, options.brandName);
  if(part==="monitor")return telemetryInstaller;
  // Preflight the PPPoE role BEFORE editing monitoring. Otherwise a rejected
  // existing PPPoE script can strand a successfully upgraded monitor role.
  // This is a fail-closed preflight, NOT an atomic rollback for runtime errors.
  if (marker) {
    const expectedApi=JSON.stringify(':local api "'+api+'"');
    const expectedProfileKey=JSON.stringify(':local profilePollKey "'+marker+'"');
    const controlPreflight=[
      "{",
      ...scriptNames(names.pppoe,"jos-erp-router-agent",marker),
      // Check both requested RouterOS time conversions before either role writes.
      intervalPreflight(pppoeSeconds),
      '  :local preflightScripts [/system script find where name=$scriptName];',
      '  :local preflightSchedulers [/system scheduler find where name=$schedulerName];',
      '  :if ([:len $preflightScripts]>1) do={:error "Combined installer: ambiguous PPPoE scripts; monitoring not changed"};',
      '  :if ([:len $preflightSchedulers]>1) do={:error "Combined installer: ambiguous PPPoE schedulers; monitoring not changed"};',
      '  :if (([:len $preflightScripts]=0) && ([:len $preflightSchedulers]>0)) do={:error "Combined installer: orphaned PPPoE scheduler; monitoring not changed"};',
      '  :if ([:len $preflightSchedulers]=1) do={',
      '    :if ([/system scheduler get [:pick $preflightSchedulers 0] on-event]!=("/system script run " . $scriptName)) do={:error "Combined installer: PPPoE scheduler ownership mismatch; monitoring not changed"};',
      '  }',
      '  :if ([:len $preflightScripts]=1) do={',
      '    :local preflightSource [/system script get [:pick $preflightScripts 0] source];',
      '    :local expectedApi '+expectedApi+';',
      '    :local expectedProfileKey '+expectedProfileKey+';',
      '    :if ([:typeof [:find $preflightSource $expectedApi]]="nil") do={:error "Combined installer: PPPoE endpoint mismatch; monitoring not changed"};',
      '    :if (([:typeof [:find $preflightSource "agent_role"]]!="nil") && ([:typeof [:find $preflightSource $expectedProfileKey]]="nil")) do={:error "Combined installer: PPPoE registration mismatch; monitoring not changed"};',
      '    :if (([:typeof [:find $preflightSource "agent_version"]]="nil") || (([:typeof [:find $preflightSource "active_sessions"]]="nil") && ([:typeof [:find $preflightSource "agent_role"]]="nil")) || ([:typeof [:find $preflightSource "/poll"]]="nil") || ([:typeof [:find $preflightSource "/ack"]]="nil")) do={:error "Combined installer: unsupported PPPoE source; monitoring not changed"};',
      '    :local preflightTokenDeclaration ":local token ";',
      '    :local preflightPos [:find $preflightSource $preflightTokenDeclaration];',
      '    :if ([:typeof $preflightPos]="nil") do={:error "Combined installer: PPPoE token declaration missing; monitoring not changed"};',
      '    :if ([:typeof [:find $preflightSource $preflightTokenDeclaration ($preflightPos+[:len $preflightTokenDeclaration])]]!="nil") do={:error "Combined installer: ambiguous PPPoE token; monitoring not changed"};',
      "    :local preflightQuoteStart ($preflightPos+[:len $preflightTokenDeclaration]);",
      "    :if ([:pick $preflightSource $preflightQuoteStart ($preflightQuoteStart+1)] != \"\\\"\") do={:error \"Combined installer: PPPoE token is unquoted; monitoring not changed\"};",
      "    :local preflightValueStart ($preflightQuoteStart+1);",
      "    :local preflightQuoteEnd [:find $preflightSource \"\\\"\" $preflightValueStart];",
      "    :if ([:typeof $preflightQuoteEnd]=\"nil\") do={:error \"Combined installer: PPPoE token closing quote missing; monitoring not changed\"};",
      "    :local preflightOldToken [:pick $preflightSource $preflightValueStart $preflightQuoteEnd];",
      "    :if (([:len $preflightOldToken]!=70) || ([:pick $preflightOldToken 0 6]!=\"josmt_\")) do={:error \"Combined installer: PPPoE token format mismatch; monitoring not changed\"};",
      '  }',
      "}",
    ].join("\n");
    // A non-mutating monitor preflight covers predictable ownership failures
    // before either role is edited. This is not a transaction or runtime rollback.
    const monitorMarker=ownedScriptMarker(origin,monitorRouterId,"monitor");
    const monitorExpectedEndpoint=JSON.stringify(':local endpoint "'+new URL(origin).origin+'/api/network-ingest/'+monitorRouterId+'"');
    const monitorPreflight=[
      "{",
      ...scriptNames(names.monitor,"jos-erp-telemetry-heartbeat",monitorMarker),
      intervalPreflight(monitorSeconds),
      '  :local monitorScripts [/system script find where name=$scriptName];',
      '  :local monitorSchedulers [/system scheduler find where name=$schedulerName];',
      '  :if ([:len $monitorScripts]>1) do={:error "Combined installer: ambiguous monitor scripts; no changes made"};',
      '  :if ([:len $monitorSchedulers]>1) do={:error "Combined installer: ambiguous monitor schedulers; no changes made"};',
      '  :if (([:len $monitorScripts]=0) && ([:len $monitorSchedulers]>0)) do={:error "Combined installer: orphaned monitor scheduler; no changes made"};',
      '  :if ([:len $monitorSchedulers]=1) do={',
      '    :if ([/system scheduler get [:pick $monitorSchedulers 0] on-event]!=("/system script run " . $scriptName)) do={:error "Combined installer: monitor scheduler ownership mismatch; no changes made"};',
      '  }',
      '  :if ([:len $monitorScripts]=1) do={',
      '    :local monitorSource [/system script get [:pick $monitorScripts 0] source];',
      '    :local expectedMonitorEndpoint '+monitorExpectedEndpoint+';',
      '    :if ([:typeof [:find $monitorSource $expectedMonitorEndpoint]]="nil") do={:error "Combined installer: monitor endpoint mismatch; no changes made"};',
      '    :if (([:typeof [:find $monitorSource "router_snapshot"]]="nil") || ([:typeof [:find $monitorSource "ping_sample"]]="nil") || ([:typeof [:find $monitorSource ":local token "]]="nil")) do={:error "Combined installer: unsupported monitor source; no changes made"};',
      '    :local monitorTokenDeclaration ":local token ";',
      '    :local monitorTokenPos [:find $monitorSource $monitorTokenDeclaration];',
      '    :if ([:typeof [:find $monitorSource $monitorTokenDeclaration ($monitorTokenPos+[:len $monitorTokenDeclaration])]]!="nil") do={:error "Combined installer: ambiguous monitor token; no changes made"};',
      '  }',
      "}",
    ].join("\n");
    return controlPreflight + "\n\n" + monitorPreflight + "\n\n" + telemetryInstaller + "\n\n" + agentInstaller;
  }
  // Legacy unbranded installers retain their already deployed behavior.
  return telemetryInstaller + "\n\n" + agentInstaller;
}
