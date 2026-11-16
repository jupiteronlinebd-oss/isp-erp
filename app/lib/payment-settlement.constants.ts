/** Client/server-safe payment gateway names. No secrets or payment operations. */
export const SETTLEMENT_GATEWAYS=["bkash","nagad","rocket","sslcommerz","manual_send_money","cash"] as const;
export type SettlementGateway=typeof SETTLEMENT_GATEWAYS[number];
export type SettlementMode="auto"|"manual";
export type SettlementStatus="pending"|"auto_settled"|"manual_settled"|"rejected";
export const SETTLEMENT_GATEWAY_LABELS:Record<SettlementGateway,string>={
 bkash:"bKash",nagad:"Nagad",rocket:"Rocket",sslcommerz:"SSLCommerz",
 manual_send_money:"Manual Send Money",cash:"Cash"
};
