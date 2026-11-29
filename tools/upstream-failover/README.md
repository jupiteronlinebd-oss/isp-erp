# Upstream route controller

Create a disabled traffic group in Settings → Upstream traffic & failover using two measured SNMP interfaces. Confirm the device/interface identities, sampling interval and traffic classification with the network operator. The optional ceiling is in Mbps. Both interfaces must report fresh measurements. Use one controller per installation and a single writer for each route pair.

On the Linux management host run `python3 agent.py /path/to/config.json /private/state/durable.json`. The service account needs a writable private state directory, verified HTTPS access to the ERP and RouterOS REST service, and credentials in the environment. Set the same independent installation secret as the Worker's `UPSTREAM_AGENT_TOKEN`. Keep writes disabled while checking the routing table. Each named route must already exist and have a distinct, operator-owned comment, gateway and ID. The agent changes only the distance of the approved primary static route. The ERP switch stops future automation; it does not revert an operator's routing choice.

```json
{
  "erp_origin": "https://erp.example.invalid",
  "tenant": "installation-id",
  "agent_token_env": "UPSTREAM_AGENT_TOKEN",
  "allow_writes": false,
  "routes": {
    "cdn-east": {
      "router_origin": "https://router.example.invalid",
      "username_env": "UPSTREAM_ROUTER_USER",
      "password_env": "UPSTREAM_ROUTER_PASSWORD",
      "table": "cdn-east",
      "destination": "0.0.0.0/0",
      "primary": {"id":"*1","gateway":"192.0.2.1","comment":"primary-cdn","distance":1},
      "backup": {"id":"*2","gateway":"198.51.100.1","comment":"backup-cdn","distance":5},
      "shift_distance": 10
    }
  }
}
```

Three distinct fresh observations and a five-minute interval between route writes are required. Only the trusted local configuration supplies router endpoints, route IDs, gateways, comments and distances. Replace the example values before enabling both the ERP rule and the host write switch. Compare the agent receipt with the network's forwarding state during an operator-supervised failover test.
