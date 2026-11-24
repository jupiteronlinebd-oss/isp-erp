#!/usr/bin/env bash
# Only Android's documented non-forwarding preinstalled dummy net is permitted.
# Host loopback-only and empty route tables are independent, mandatory checks.
guest_default_routes_are_offline() {
  local routes=$1 line
  while IFS= read -r line || [[ -n $line ]]; do
    line="${line%$'\r'}"
    # Strip output padding only. Reject extra attributes such as via/nexthop.
    line="${line%"${line##*[![:blank:]]}"}"
    if [[ $line =~ ^[[:blank:]]*(default|0[.]0[.]0[.]0/0|::/0)([[:blank:]]|$) ]]; then
      case "$line" in
        'default dev dummy0 table 1002 proto static scope link'|\
        'default dev dummy0 table 1002 proto static metric 1024 pref medium') ;;
        *) printf 'Unexpected guest default route; refusing QA: %s\n' "$line" >&2; return 1 ;;
      esac
    fi
  done < "$routes"
}
host_namespace_is_loopback_only() {
  local links routes4 routes6
  links=$(ip -o link show | cut -d: -f2 | xargs) || return 1
  routes4=$(ip -4 route show) || return 1
  routes6=$(ip -6 route show) || return 1
  [[ $links == lo && -z $routes4 && -z $routes6 ]]
}
