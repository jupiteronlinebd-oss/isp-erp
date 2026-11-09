# JupiterBD JOS-R5 — PPPoE session + usage accounting sender
# Target: RouterOS v7.24.x (JOS-R5)
# Separate from jupiterbd-telemetry-heartbeat and aggregate traffic sampler.
# Reads active PPPoE sessions and matching dynamic interface counters only.
# RX-BYTE = subscriber upload; TX-BYTE = subscriber download (verified on JOS-R5).
#
# Replace the three placeholders privately. Reuse the existing telemetry router ID
# and the same per-router token already used by the working heartbeat.
# Do not paste the token into chat, screenshots, or GitHub.
#
# First run manually. Enable ERP BTRC accounting + session + usage for this router
# before running. Keep flow/NAT/DNS disabled.

:local endpoint "<WORKER_HTTPS_ORIGIN>/api/network-accounting-ingest/<ROUTER_ID>"
:local token "<ONE_TIME_TOKEN>"
:local d [/system clock get date]
:local t [/system clock get time]
:if ([:len $d] != 10) do={ :error "Expected RouterOS v7 ISO date; accounting not sent" }
:local stamp ($d . "T" . $t . "+06:00")
:local runId ($d . "T" . $t)
:local batch 0
:local sessionRecords ""
:local usageRecords ""
:local sessionCount 0
:local usageCount 0
:local sentSessions 0
:local sentUsage 0

:foreach p in=[/ppp active print as-value] do={
    :local username ($p->"name")
    :local service ($p->"service")
    :local sessionId ($p->"session-id")
    :local remoteIp ($p->"address")
    :local callerId ($p->"caller-id")
    :if (($service = "pppoe") && ([:len $username] > 0) && ([:len $sessionId] > 0)) do={
        :local iface ("<pppoe-" . $username . ">")
        :local stats [/interface print stats as-value where name=$iface]
        :if ([:len $stats] > 0) do={
            :local stat [:pick $stats 0]
            :local rx [:tonum ($stat->"rx-byte")]
            :local tx [:tonum ($stat->"tx-byte")]
            :if (([:typeof $rx] != "nil") && ([:typeof $tx] != "nil")) do={
                :local sessionRecord ("{\\"pppoe_username\\":\\"" . $username . "\\",\\"session_id\\":\\"" . $sessionId . "\\",\\"caller_id\\":\\"" . $callerId . "\\",\\"service_name\\":\\"pppoe\\",\\"remote_ip\\":\\"" . $remoteIp . "\\",\\"status\\":\\"active\\",\\"started_at\\":\\"" . $stamp . "\\",\\"duration_seconds\\":0,\\"upload_bytes\\":" . $rx . ",\\"download_bytes\\":" . $tx . "}")
                :local usageRecord ("{\\"pppoe_username\\":\\"" . $username . "\\",\\"session_id\\":\\"" . $sessionId . "\\",\\"remote_ip\\":\\"" . $remoteIp . "\\",\\"upload_bytes_total\\":" . $rx . ",\\"download_bytes_total\\":" . $tx . ",\\"sampled_at\\":\\"" . $stamp . "\\"}")

                :if ($sessionCount = 0) do={ :set sessionRecords $sessionRecord } else={ :set sessionRecords ($sessionRecords . "," . $sessionRecord) }
                :if ($usageCount = 0) do={ :set usageRecords $usageRecord } else={ :set usageRecords ($usageRecords . "," . $usageRecord) }
                :set sessionCount ($sessionCount + 1)
                :set usageCount ($usageCount + 1)

                :if ($sessionCount >= 20) do={
                    :set batch ($batch + 1)
                    :local payload ("{\\"event_id\\":\\"JOSR5-S-" . $runId . "-" . $batch . "\\",\\"event_type\\":\\"pppoe_session\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"records\\":[" . $sessionRecords . "]}")
                    /tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$payload check-certificate=yes keep-result=no
                    :set sentSessions ($sentSessions + $sessionCount)
                    :set sessionRecords ""
                    :set sessionCount 0
                }
                :if ($usageCount >= 20) do={
                    :set batch ($batch + 1)
                    :local payload ("{\\"event_id\\":\\"JOSR5-U-" . $runId . "-" . $batch . "\\",\\"event_type\\":\\"pppoe_usage_sample\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"records\\":[" . $usageRecords . "]}")
                    /tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$payload check-certificate=yes keep-result=no
                    :set sentUsage ($sentUsage + $usageCount)
                    :set usageRecords ""
                    :set usageCount 0
                }
            }
        }
    }
}

:if ($sessionCount > 0) do={
    :set batch ($batch + 1)
    :local payload ("{\\"event_id\\":\\"JOSR5-S-" . $runId . "-" . $batch . "\\",\\"event_type\\":\\"pppoe_session\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"records\\":[" . $sessionRecords . "]}")
    /tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$payload check-certificate=yes keep-result=no
    :set sentSessions ($sentSessions + $sessionCount)
}
:if ($usageCount > 0) do={
    :set batch ($batch + 1)
    :local payload ("{\\"event_id\\":\\"JOSR5-U-" . $runId . "-" . $batch . "\\",\\"event_type\\":\\"pppoe_usage_sample\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"records\\":[" . $usageRecords . "]}")
    /tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$payload check-certificate=yes keep-result=no
    :set sentUsage ($sentUsage + $usageCount)
}
:log info ("JupiterBD BTRC accounting sent: sessions=" . $sentSessions . " usage=" . $sentUsage . " batches=" . $batch)
