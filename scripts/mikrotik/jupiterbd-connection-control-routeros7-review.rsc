# RouterOS 7.24+ REVIEW-ONLY extension for the EXISTING JupiterBD 30s telemetry script.
# Append only AFTER validating against a test PPPoE account. Do not add a second scheduler.
# Set these values from the existing telemetry sender configuration; NEVER commit real tokens.
:local origin "https://erp.jupiterbd.net"
:local routerId "REPLACE_TELEMETRY_ROUTER_ID"
:local token "REPLACE_EXISTING_64_HEX_BEARER_TOKEN"
:local controlEndpoint ($origin . "/api/network-ingest/" . $routerId . "/connection-commands")
:local authHeader ("Authorization: Bearer " . $token)
:local jsonHeaders ($authHeader . ",Content-Type: application/json")
:do {
 :local response [/tool fetch url=$controlEndpoint http-method=get http-header-field=$authHeader output=user as-value check-certificate=yes]
 :local doc [:deserialize from=json value=($response->"data")]
 :if (($doc->"success") != true) do={ :error "Control pull rejected" }
 :local commands ($doc->"commands")
 :if ([:typeof $commands] != "array") do={ :error "Invalid control response" }
 :foreach command in=$commands do={
  :local customerId ($command->"customer_id")
  :local version ($command->"version")
  :local login ($command->"pppoe_username")
  :local desired ($command->"desired_state")
  :local appliedText "false"
  :local observedJson "null"
  :local failure "no_exact_pppoe_secret"
  :do {
   :if (([:typeof $login] != "str") || ([:len $login] = 0) || (($desired != "on") && ($desired != "off"))) do={ :error "Invalid control command" }
   :local secrets [/ppp secret find where name=$login]
   :if ([:len $secrets] = 1) do={
    :local secret [:pick $secrets 0]
    :set failure "router_action_failed"
    :if ($desired = "off") do={
     /ppp secret set $secret disabled=yes
     :foreach activeId in=[/ppp active find where name=$login] do={ /ppp active remove $activeId }
    } else={
     /ppp secret set $secret disabled=no
    }
    :local observed "on"
    :if ([/ppp secret get $secret disabled] = true) do={ :set observed "off" }
    :set observedJson ("\"" . $observed . "\"")
    :if ($observed = $desired) do={
     :if (($desired = "on") || ([:len [/ppp active find where name=$login]] = 0)) do={
      :set appliedText "true"
      :set failure ""
     } else={ :set failure "active_session_still_present" }
    } else={ :set failure "observed_state_mismatch" }
   }
  } on-error={ :set appliedText "false"; :set failure "router_action_failed" }
  # Error strings are fixed codes (no unsanitized PPPoE username/token in JSON).
  :local ackBody ("{\"customer_id\":" . $customerId . ",\"version\":" . $version . ",\"desired_state\":\"" . $desired . "\",\"applied\":" . $appliedText . ",\"observed_state\":" . $observedJson . ",\"error\":\"" . $failure . "\"}")
  :do {
   /tool fetch url=$controlEndpoint http-method=post http-header-field=$jsonHeaders http-data=$ackBody check-certificate=yes keep-result=no
  } on-error={ :log warning "JupiterBD connection ACK failed; ERP keeps command retryable" }
 }
} on-error={ :log warning "JupiterBD connection control pull unavailable; ERP pending queue preserved" }
