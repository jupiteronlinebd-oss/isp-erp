/**
 * RouterOS 7.24+ PPPoE-only agent. No telemetry token rotation or new scheduler.
 * The terminal installer does not overwrite an existing script or auto-execute.
 * Hook the named script into the existing 30s telemetry sender after TEST approval.
 */
const AGENT_SOURCE = ":local origin \"https://erp.jupiterbd.net\"\n:local routerId \"REPLACE_TELEMETRY_ROUTER_ID\"\n:local token \"REPLACE_EXISTING_64_HEX_BEARER_TOKEN\"\n:local controlEndpoint ($origin . \"/api/mikrotik/pppoe-agents/\" . $routerId . \"/commands\")\n:local authHeader (\"Authorization: Bearer \" . $token)\n:local jsonHeaders ($authHeader . \",Content-Type: application/json\")\n:do {\n :local response [/tool fetch url=$controlEndpoint http-method=get http-header-field=$authHeader output=user as-value check-certificate=yes]\n :local doc [:deserialize from=json value=($response->\"data\")]\n :if (($doc->\"success\") != true) do={ :error \"Control pull rejected\" }\n :local commands ($doc->\"commands\")\n :if ([:typeof $commands] != \"array\") do={ :error \"Invalid control response\" }\n :foreach command in=$commands do={\n  :local customerId ($command->\"customer_id\")\n  :local version ($command->\"version\")\n  :local login ($command->\"pppoe_username\")\n  :local desired ($command->\"desired_state\")\n  :local appliedText \"false\"\n  :local observedJson \"null\"\n  :local failure \"no_exact_pppoe_secret\"\n  :do {\n   :if (([:typeof $login] != \"str\") || ([:len $login] = 0) || (($desired != \"on\") && ($desired != \"off\"))) do={ :error \"Invalid control command\" }\n   :local secrets [/ppp secret find where name=$login]\n   :if ([:len $secrets] = 1) do={\n    :local secret [:pick $secrets 0]\n    :set failure \"router_action_failed\"\n    :if ($desired = \"off\") do={\n     /ppp secret set $secret disabled=yes\n     :foreach activeId in=[/ppp active find where name=$login] do={ /ppp active remove $activeId }\n    } else={\n     /ppp secret set $secret disabled=no\n    }\n    :local observed \"on\"\n    :if ([/ppp secret get $secret disabled] = true) do={ :set observed \"off\" }\n    :set observedJson (\"\\\"\" . $observed . \"\\\"\")\n    :if ($observed = $desired) do={\n     :if (($desired = \"on\") || ([:len [/ppp active find where name=$login]] = 0)) do={\n      :set appliedText \"true\"\n      :set failure \"\"\n     } else={ :set failure \"active_session_still_present\" }\n    } else={ :set failure \"observed_state_mismatch\" }\n   }\n  } on-error={ :set appliedText \"false\"; :set failure \"router_action_failed\" }\n  # Error strings are fixed codes (no unsanitized PPPoE username/token in JSON).\n  :local ackBody (\"{\\\"customer_id\\\":\" . $customerId . \",\\\"version\\\":\" . $version . \",\\\"desired_state\\\":\\\"\" . $desired . \"\\\",\\\"applied\\\":\" . $appliedText . \",\\\"observed_state\\\":\" . $observedJson . \",\\\"error\\\":\\\"\" . $failure . \"\\\"}\")\n  :do {\n   /tool fetch url=$controlEndpoint http-method=post http-header-field=$jsonHeaders http-data=$ackBody check-certificate=yes keep-result=no\n  } on-error={ :log warning \"JupiterBD connection ACK failed; ERP keeps command retryable\" }\n }\n} on-error={ :log warning \"JupiterBD connection control pull unavailable; ERP pending queue preserved\" }";
const agentScriptName = "jupiterbd-erp-pppoe-agent";
export const PPPOE_AGENT_SCHEDULER_HOOK = "/system script run jupiterbd-erp-pppoe-agent";
export function buildPppoeAgentTerminalInstaller(routerId:number, token:string, webhookName:string):string{
 if(!Number.isSafeInteger(routerId)||routerId<=0)throw new Error("Invalid router ID");
 if(!/^[a-f0-9]{64}$/i.test(token))throw new Error("Invalid one-time agent key");
 if(!/^[A-Za-z0-9_-]{1,60}$/.test(webhookName))throw new Error("Invalid webhook name");
 // No user-controlled script injection; only validated hex and numbers are injected.
 const source=AGENT_SOURCE
  .replace("REPLACE_TELEMETRY_ROUTER_ID",String(routerId))
  .replace("REPLACE_EXISTING_64_HEX_BEARER_TOKEN",token);
 // RouterOS braces preserve nested code in source; existing scripts remain untouched.
 return [
  "# JupiterBD PPPoE Agent / Webhook: "+webhookName,
  "# This installs ONLY the named script. No extra scheduler; no auto-execution.",
  "# If the agent name already exists, stop and back up the original before replacing.",
  ':local existing [/system script find where name="'+agentScriptName+'"]',
  ':local legacy [/system script find where name="JOS-ERP"]',
  ':if (([:len $existing] != 0) || ([:len $legacy] != 0)) do={ :error "Existing JOS-ERP / JupiterBD PPPoE agent detected: NOT overwritten" }',
  '/system script add name="'+agentScriptName+'" comment="'+webhookName+' (JupiterBD ERP PPPoE)" policy=read,write,test,sensitive source={',
  source,
  '}',
  ':put "JupiterBD PPPoE agent script installed. Test with a DEMO PPPoE user, then append /system script run '+agentScriptName+' to the EXISTING telemetry script. Do not add another scheduler."'
 ].join("\n");
}
