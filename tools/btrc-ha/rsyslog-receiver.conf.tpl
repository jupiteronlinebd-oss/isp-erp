# JupiterBD BTRC high-availability receiver (one independent server).
# Bind ONLY to the verified WireGuard address. No public syslog listener.
# RouterOS must send CEF with newline delimiter over TCP INSIDE WireGuard.
# Review this file and use install-receiver.sh --apply on each independent host.
#
# Important: omfile sync=on prioritizes durability over maximum throughput.
# Benchmark NAT volume before enabling firewall/NAT log export.
module(load="imtcp")

template(
  name="JupiterBtrcDailyFile"
  type="string"
  string="/var/log/jupiterbd-btrc/%timegenerated:::date-year%/%timegenerated:::date-month%/%timegenerated:::date-day%/jupiter-r5.cef.log"
)
template(
  name="JupiterBtrcPreserveRaw"
  type="string"
  string="%timegenerated:::date-rfc3339% received_from=%fromhost-ip% %rawmsg%\n"
)

ruleset(name="jupiter_btrc_receive") {
  action(
    type="omfile"
    dynaFile="JupiterBtrcDailyFile"
    template="JupiterBtrcPreserveRaw"
    createDirs="on"
    dirCreateMode="0750"
    fileCreateMode="0640"
    fileOwner="syslog"
    fileGroup="adm"
    flushOnTXEnd="on"
    sync="on"
  )
  stop
}

# One listener per host; repeat on an entirely different BD site/POP server.
# Never bind to 0.0.0.0 or publish the port to the internet.
input(type="imtcp" address="__BTRC_WG_BIND_IP__" port="__BTRC_PORT__" ruleset="jupiter_btrc_receive")
