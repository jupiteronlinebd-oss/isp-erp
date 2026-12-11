/** Public VPN node registry contract. Private keys and enrollment grants never
 * belong in these browser-visible values. Every node belongs to one installation. */
export const vpnNodeProtocols = ["wireguard", "l2tp_ike", "l2tp_nat_t", "sstp", "openvpn", "controller"] as const;
export type VpnNodeProtocol = typeof vpnNodeProtocols[number];
export type VpnNodePort = {protocol: VpnNodeProtocol; transport: "tcp" | "udp"; port: number};
export type VpnNodeLifecycle = "draft" | "enrolling" | "verified" | "active" | "disabled";
export type VpnNodeDraft = {
  name: string;
  vpnEndpoint: string;
  publicAddress: string;
  controlOrigin: string;
  controlPort: number;
  allowedPorts: VpnNodePort[];
  subnetCidr: string;
  gateway: string;
  hostId: string;
  namespace: string;
};
export type VpnNodeEnrollment = {
  enrolledAt: string;
  requestKeyId: string;
  requestPublicKey: string;
  responseKeyId: string;
  responsePublicKey: string;
  wireguardPublicKey: string;
  csrPem: string;
  csrSha256: string;
  certificatePem: string;
  certificateSha256: string;
  caPem: string;
  caSha256: string;
  certificateExpiresAt: string;
};
export type VpnNodeHealth = {
  checkedAt: string;
  configurationRevision: number;
  configurationSha256: string;
  hostId: string;
  version: string;
  signatureVerified: boolean;
  tlsVerified: boolean;
  hostReady: boolean;
  externalIngressVerified: boolean;
  ingressEvidenceSha256: string | null;
};
export type VpnNode = VpnNodeDraft & {
  id: string;
  tenantId: string;
  lifecycle: VpnNodeLifecycle;
  revision: number;
  configurationRevision: number;
  configurationSha256: string;
  enrollment: VpnNodeEnrollment | null;
  health: VpnNodeHealth | null;
  createdAt: string;
  updatedAt: string;
};
export type VpnNodePage = {nodes: VpnNode[]; nextCursor: string | null; tenantId: string};
export type SaveVpnNodeInput = VpnNodeDraft & {id?: string; revision?: number; tenantId?: string};
export const vpnNodeProtocolLabels: Record<VpnNodeProtocol, string> = {
  wireguard: "WireGuard", l2tp_ike: "L2TP / IKE", l2tp_nat_t: "L2TP / NAT-T",
  sstp: "SSTP", openvpn: "OpenVPN", controller: "Controller HTTPS",
};
