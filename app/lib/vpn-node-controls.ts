/** Additive stable visibility identities shared with the existing installation
 * visibility editor. OFF removes the matching node control from the workspace. */
export const vpnNodeControlKeys=["workspace","action.add","action.edit","action.refresh","action.enrollment","action.renew_identity","action.download_identity","action.check_ingress","action.import_diagnostic","action.activate","action.disable","action.set_default",
  "section.summary","section.details","section.enrollment","section.identity_renewal","section.ingress","section.activation","section.protocols","section.import","section.firewall",
  "protocol.wireguard","protocol.l2tp","protocol.sstp","protocol.openvpn","protocol.controller",
  "field.name","field.vpnEndpoint","field.publicAddress","field.controlOrigin","field.subnetCidr","field.gateway","field.hostId","field.namespace","field.search","field.routerNode",
  "field.port.wireguard","field.port.l2tp_ike","field.port.l2tp_nat_t","field.port.sstp","field.port.openvpn","field.port.controller"] as const;
