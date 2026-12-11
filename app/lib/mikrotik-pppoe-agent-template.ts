/**
 * RouterOS 7.24+ PPPoE-only agent. No telemetry token rotation or new scheduler.
 * The terminal installer does not overwrite an existing script or auto-execute.
 * Hook the named script into the existing 30s telemetry sender after TEST approval.
 */
const AGENT_SOURCE = String.raw`:local origin REPLACE_ERP_ORIGIN
:local routerId "REPLACE_TELEMETRY_ROUTER_ID"
:local token "REPLACE_EXISTING_64_HEX_BEARER_TOKEN"
:local controlEndpoint ($origin . "/api/mikrotik/pppoe-agents/" . $routerId . "/commands")
:local authHeader ("Authorization: Bearer " . $token)
:local jsonHeaders ($authHeader . ",Content-Type: application/json")
:do {
 :local josResponse [/tool fetch url=$controlEndpoint http-method=get http-header-field=$authHeader output=user as-value check-certificate=yes]
 :local josDoc [:deserialize from=json value=($josResponse->"data") options=json.no-string-conversion]
 :if (($josDoc->"success") != true) do={ :error "pull_rejected" }
 :local josCommands ($josDoc->"commands")
 :if ([:typeof $josCommands] != "array") do={ :error "invalid_command_list" }
 :foreach josCommand in=$josCommands do={
  :if ([:typeof $josCommand] = "array") do={
   :local josCustomerId ($josCommand->"customer_id")
   :local josVersion ($josCommand->"version")
   :local josLogin ($josCommand->"pppoe_username")
   :local josDesired ($josCommand->"desired_state")
   :local josValid true
   :if (([:typeof $josCustomerId] != "num") || ([:typeof $josVersion] != "num")) do={ :set josValid false } else={
    :if (($josCustomerId < 1) || ($josCustomerId > 9007199254740991) || ($josVersion < 1) || ($josVersion > 9007199254740991)) do={ :set josValid false }
   }
   :if (([:typeof $josLogin] != "str") || ([:len $josLogin] = 0) || ([:typeof $josDesired] != "str") || (($josDesired != "on") && ($josDesired != "off"))) do={ :set josValid false }
   :if ($josValid = true) do={
    :local josApplied false
    :local josObserved ""
    :local josFailure "no_exact_pppoe_secret"
    :do {
     :local josSecrets [/ppp secret find where name=$josLogin]
     :if ([:len $josSecrets] = 1) do={
      :local josSecret [:pick $josSecrets 0]
      :local josService [/ppp secret get $josSecret service]
      :if (($josService = "pppoe") || ($josService = "any")) do={
       :set josFailure "router_action_failed"
       :if ($josDesired = "off") do={
        /ppp secret set $josSecret disabled=yes
        :foreach josActive in=[/ppp active find where name=$josLogin] do={
         :if ([/ppp active get $josActive service] = "pppoe") do={ /ppp active remove $josActive }
        }
       } else={ /ppp secret set $josSecret disabled=no }
       :local josDisabled [/ppp secret get $josSecret disabled]
       :if ([:typeof $josDisabled] != "bool") do={ :error "invalid_disabled_readback" }
       :set josObserved "on"
       :if ($josDisabled = true) do={ :set josObserved "off" }
       :local josActiveRemains false
       :if ($josDesired = "off") do={
        :foreach josActive in=[/ppp active find where name=$josLogin] do={
         :if ([/ppp active get $josActive service] = "pppoe") do={ :set josActiveRemains true }
        }
       }
       :if ($josObserved = $josDesired) do={
        :if ($josActiveRemains = false) do={ :set josApplied true; :set josFailure "" } else={ :set josFailure "active_session_still_present" }
       } else={ :set josFailure "observed_state_mismatch" }
      } else={ :set josFailure "secret_not_pppoe" }
     }
    } on-error={ :set josApplied false; :set josFailure "router_action_failed" }
    # Missing observed_state means unknown; never serialize the string "null".
    :local josAck {"customer_id"=$josCustomerId;"version"=$josVersion;"desired_state"=$josDesired;"applied"=$josApplied;"error"=$josFailure}
    :if (($josObserved = "on") || ($josObserved = "off")) do={ :set ($josAck->"observed_state") $josObserved }
    :do {
     :local josAckBody [:serialize to=json value=$josAck options=json.no-string-conversion]
     :local josAckResponse [/tool fetch url=$controlEndpoint http-method=post http-header-field=$jsonHeaders http-data=$josAckBody output=user as-value check-certificate=yes]
     :local josReceipt [:deserialize from=json value=($josAckResponse->"data") options=json.no-string-conversion]
     :if (($josReceipt->"success") != true) do={ :error "ack_rejected" }
     :if ($josApplied = true) do={
      :if (($josReceipt->"sync_state") != "synced") do={ :error "ack_not_synced" }
     } else={
      :if (($josReceipt->"sync_state") != "failed") do={ :error "ack_not_recorded" }
      :log warning "JupiterBD pppoe_apply_unverified"
     }
    } on-error={ :log warning "JupiterBD pppoe_ack_unverified_retry_pending" }
   } else={ :log warning "JupiterBD pppoe_invalid_command" }
  } else={ :log warning "JupiterBD pppoe_invalid_command" }
 }
} on-error={ :log warning "JupiterBD pppoe_pull_unavailable_retry_pending" }`;
const agentScriptName = "jupiterbd-erp-pppoe-agent";
export const PPPOE_AGENT_SCHEDULER_HOOK = "/system script run jupiterbd-erp-pppoe-agent";
export function buildPppoeAgentTerminalInstaller(routerId:number, token:string, webhookName:string, origin:string):string{
 if(!Number.isSafeInteger(routerId)||routerId<=0)throw new Error("Invalid router ID");
 if(!/^[a-f0-9]{64}$/i.test(token))throw new Error("Invalid one-time agent key");
 if(!/^[A-Za-z0-9_-]{1,60}$/.test(webhookName))throw new Error("Invalid webhook name");
 let parsed:URL;
 try{parsed=new URL(origin);if(parsed.protocol!=="https:"||parsed.username||parsed.password||parsed.pathname!=="/"||parsed.search||parsed.hash)throw new Error();}
 catch{throw new Error("A trusted HTTPS ERP origin is required");}
 const originLiteral=JSON.stringify(parsed.origin).replace(/\$/g,()=>"\\$");
 // No user-controlled script injection; only validated hex and numbers are injected.
 const source=AGENT_SOURCE
  .replace("REPLACE_ERP_ORIGIN",originLiteral)
  .replace("REPLACE_TELEMETRY_ROUTER_ID",String(routerId))
  .replace("REPLACE_EXISTING_64_HEX_BEARER_TOKEN",token);
 // RouterOS braces preserve nested code in source; existing scripts remain untouched.
 return [
  "{",
  "# JupiterBD PPPoE Agent / Webhook: "+webhookName,
  "# This installs ONLY the named script. No extra scheduler; no auto-execution.",
  "# If the agent name already exists, stop and back up the original before replacing.",
  ':local existing [/system script find where name="'+agentScriptName+'"]',
  ':local legacy [/system script find where name="JOS-ERP"]',
  ':if (([:len $existing] != 0) || ([:len $legacy] != 0)) do={ :error "Existing JOS-ERP / JupiterBD PPPoE agent detected: NOT overwritten" }',
  '/system script add name="'+agentScriptName+'" comment="'+webhookName+' (JupiterBD ERP PPPoE)" policy=read,write,test,sensitive source={',
  source,
  '}',
  ':put "JupiterBD PPPoE agent script installed. Test with a DEMO PPPoE user, then append /system script run '+agentScriptName+' to the EXISTING telemetry script. Do not add another scheduler."',
  '}'
 ].join("\n");
}
