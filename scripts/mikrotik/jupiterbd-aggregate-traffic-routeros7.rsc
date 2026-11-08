# JupiterBD ISP ERP — RouterOS v7 aggregate traffic sampler
# Tested syntax target: RouterOS v7.24.x. Sends one aggregate RX/TX sample every 30 seconds.
# This reports router-wide aggregate traffic, NOT a single WAN interface's throughput.
# Replace all three placeholders before importing. Never share the token.

:local endpoint "<WORKER_HTTPS_ORIGIN>/api/network-ingest/<ROUTER_ID>"
:local token "<ONE_TIME_TOKEN>"

:local d [/system clock get date]
:local t [/system clock get time]
:if ([:len $d] != 10) do={ :error "Unexpected date format; traffic sample not sent" }

:global jupiterRxBps 0
:global jupiterTxBps 0

/interface monitor-traffic aggregate once do={
    :global jupiterRxBps
    :global jupiterTxBps
    :set jupiterRxBps $"received-bits-per-second"
    :set jupiterTxBps $"sent-bits-per-second"
}

:local rx [:tonum $jupiterRxBps]
:local tx [:tonum $jupiterTxBps]
:if ([:typeof $rx] = "nil" || [:typeof $tx] = "nil") do={ :error "Could not read aggregate traffic counters" }

:local stamp ($d . "T" . $t . "+06:00")
:local eventId ($d . "T" . $t . "-aggregate")
:local payload ("{\\"event_id\\":\\"" . $eventId . "\\",\\"event_type\\":\\"traffic_sample\\",\\"interface_name\\":\\"aggregate\\",\\"rx_bps\\":" . $rx . ",\\"tx_bps\\":" . $tx . ",\\"timestamp\\":\\"" . $stamp . "\\"}")

/tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer " . $token . ",Content-Type: application/json") http-data=$payload check-certificate=yes keep-result=no
