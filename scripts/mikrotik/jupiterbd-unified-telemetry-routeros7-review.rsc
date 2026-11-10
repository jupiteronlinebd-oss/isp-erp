# JupiterBD ERP RouterOS 7 unified telemetry REVIEW ONLY - DO NOT INSTALL UNTIL VALIDATED
# No secrets committed. Existing router script must not be replaced without testing.
# Single 30-second scheduler planned; manually test before scheduling.
:local origin "https://erp.jupiterbd.net"
:local routerId "REPLACE_ROUTER_ID"
:local token "REPLACE_64_HEX_TOKEN"
:local gatewayAddress "172.18.31.102"
:local endpoint ($origin . "/api/network-ingest/" . $routerId)
:local pullUrl ($endpoint . "/ping-targets")
:local headers ("Authorization: Bearer " . $token . ",Content-Type: application/json")
:local auth ("Authorization: Bearer " . $token)
:local d [/system clock get date]
:local t [/system clock get time]
:if ([:len $d] != 10) do={ :error "Unexpected date format" }
:if ([/system clock get time-zone-name] != "Asia/Dhaka") do={ :error "Router timezone must be Asia/Dhaka" }
:local stamp ($d . "T" . $t . "+06:00")
:local prefix ($routerId . "-" . $d . "-" . $t)
:do {
 :local body ("{\"event_id\":\"hb-" . $prefix . "\",\"event_type\":\"heartbeat\",\"timestamp\":\"" . $stamp . "\"}")
 /tool fetch url=$endpoint http-method=post http-header-field=$headers http-data=$body check-certificate=yes keep-result=no
} on-error={ :log warning "JupiterBD heartbeat failed" }
:do {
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
 :if (([:typeof $rx] = "nil") || ([:typeof $tx] = "nil")) do={ :error "Missing counters" }
 :local body ("{\"event_id\":\"traffic-" . $prefix . "\",\"event_type\":\"traffic_sample\",\"interface_name\":\"aggregate\",\"rx_bps\":" . $rx . ",\"tx_bps\":" . $tx . ",\"timestamp\":\"" . $stamp . "\"}")
 /tool fetch url=$endpoint http-method=post http-header-field=$headers http-data=$body check-certificate=yes keep-result=no
} on-error={ :log warning "JupiterBD traffic failed" }
:do {
 :local identity [/system identity get name]
 :local board [/system resource get board-name]
 :local version [/system resource get version]
 :local uptime [/system resource get uptime]
 :local cpu [/system resource get cpu-load]
 :local free [/system resource get free-memory]
 :local total [/system resource get total-memory]
 :local body ("{\\"event_id\\":\\"meta-" . $prefix . "\\",\\"event_type\\":\\"router_snapshot\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"identity\\":\\"" . $identity . "\\",\\"board_name\\":\\"" . $board . "\\",\\"routeros_version\\":\\"" . $version . "\\",\\"uptime\\":\\"" . $uptime . "\\",\\"cpu_load\\":" . $cpu . ",\\"free_memory\\":" . $free . ",\\"total_memory\\":" . $total . "}")
 /tool fetch url=$endpoint http-method=post http-header-field=$headers http-data=$body check-certificate=yes keep-result=no
} on-error={ :log warning "JupiterBD snapshot failed" }
:do {
 :local ifIndex 0
 :foreach iface in=[/interface find] do={
  :set ifIndex ($ifIndex + 1)
  :if ($ifIndex <= 50) do={
   :local ifName [/interface get $iface name]
   :local ifState "down"
   :if ([/interface get $iface running] = true) do={ :set ifState "up" }
   :local body ("{\\"event_id\\":\\"if-" . $prefix . "-" . $ifIndex . "\\",\\"event_type\\":\\"link_status\\",\\"timestamp\\":\\"" . $stamp . "\\",\\"interface_name\\":\\"" . $ifName . "\\",\\"link_type\\":\\"interface\\",\\"status\\":\\"" . $ifState . "\\"}")
   :do { /tool fetch url=$endpoint http-method=post http-header-field=$headers http-data=$body check-certificate=yes keep-result=no } on-error={ :log warning "JupiterBD interface status failed" }
  }
 }
} on-error={ :log warning "JupiterBD interface scan failed" }
:local fixedTargets {"google,google.com";"facebook,facebook.com";"youtube,youtube.com";"whatsapp,whatsapp.com";"imo,imo.im";"cloudflare,cloudflare.com";"gateway,172.18.31.102"}
:foreach entry in=$fixedTargets do={
 :local sep [:find $entry ","]
 :local k [:pick $entry 0 $sep]
 :local a [:pick $entry ($sep + 1) [:len $entry]]
 :do {
  :local received [/ping address=$a count=3 interval=300ms]
  :local loss (100 - ($received * 100 / 3))
  :local state "offline"
  :if ($received > 0) do={ :set state "online" }
  :local body ("{\"event_id\":\"fixed-" . $k . "-" . $prefix . "\",\"event_type\":\"ping_sample\",\"target_key\":\"" . $k . "\",\"target_address\":\"" . $a . "\",\"status\":\"" . $state . "\",\"packet_loss\":" . $loss . ",\"timestamp\":\"" . $stamp . "\"}")
  /tool fetch url=$endpoint http-method=post http-header-field=$headers http-data=$body check-certificate=yes keep-result=no
 } on-error={ :log warning ("JupiterBD fixed ping failed " . $k) }
}
:do {
 :local response [/tool fetch url=$pullUrl http-method=get http-header-field=$auth output=user as-value check-certificate=yes]
 :local doc [:deserialize from=json value=($response->"data")]
 :if (($doc->"success") != true) do={ :error "Target pull rejected" }
 :local targets ($doc->"targets")
 :if ([:typeof $targets] != "array") do={ :error "Invalid targets" }
 :global jupiterCustomCursor
 :if ([:typeof $jupiterCustomCursor] != "num") do={ :set jupiterCustomCursor 0 }
 :local total [:len $targets]
 :if ($total > 0) do={
  :if ($jupiterCustomCursor >= $total) do={ :set jupiterCustomCursor 0 }
  :local quota 8
  :if ($total < $quota) do={ :set quota $total }
  :for i from=0 to=($quota - 1) do={
   :local index (($jupiterCustomCursor + $i) % $total)
   :local target ($targets->$index)
   :local key ($target->"target_key")
   :local address ($target->"address")
   :if (([:typeof $key] = "str") && ([:typeof $address] = "str") && ([:len $address] > 0)) do={
    :do {
     :local received [/ping address=$address count=3 interval=300ms]
     :local loss (100 - ($received * 100 / 3))
     :local state "offline"
     :if ($received > 0) do={ :set state "online" }
     :local body ("{\"event_id\":\"site-" . $key . "-" . $prefix . "\",\"event_type\":\"ping_sample\",\"target_key\":\"" . $key . "\",\"target_address\":\"" . $address . "\",\"status\":\"" . $state . "\",\"packet_loss\":" . $loss . ",\"timestamp\":\"" . $stamp . "\"}")
     /tool fetch url=$endpoint http-method=post http-header-field=$headers http-data=$body check-certificate=yes keep-result=no
    } on-error={ :log warning ("JupiterBD custom ping failed " . $address) }
   }
  }
  :set jupiterCustomCursor (($jupiterCustomCursor + $quota) % $total)
 }
} on-error={ :log warning "JupiterBD custom target pull failed" }
