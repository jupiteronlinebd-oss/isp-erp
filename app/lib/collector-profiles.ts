import {transports, type Transport} from "./mikrotik-workspace";
import {validProfile, type Profile} from "./olt-switch";

export const collectorDrivers = {
  OLT: "OLT · SNMP", SWITCH: "Switch · SNMP", ROUTER: "Router · SNMP",
  mikrotik: "MikroTik RouterOS", attendance: "Attendance connector"
} as const;
export type Driver = keyof typeof collectorDrivers;
export type CollectorPreset = {
  name: string; deviceType: string; vendor: string; model: string; driver: Driver;
  port: number | null; interval: number | null; transport: Transport | null;
  adapter: string; mappings: Profile;
};
export type PresetRow = {id: string; revision: number; published: boolean; preset: CollectorPreset};
export const snmpDriver = (driver: Driver) => driver === "OLT" || driver === "SWITCH" || driver === "ROUTER";
const clean = (s: unknown, max: number) => typeof s === "string" && s.length <= max && s.trim() === s && !/[\x00-\x1f\x7f]/.test(s);
const whole = (n: unknown, max: number) => n === null || typeof n === "number" && Number.isSafeInteger(n) && n >= 1 && n <= max;
export function validCollectorPreset(value: unknown): value is CollectorPreset {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as CollectorPreset;
  if (Object.keys(p).some(k => !["name","deviceType","vendor","model","driver","port","interval","transport","adapter","mappings"].includes(k)) ||
      !clean(p.name,100) || !p.name || !clean(p.deviceType,80) || !p.deviceType || !clean(p.vendor,80) || !p.vendor ||
      !clean(p.model,100) || !Object.hasOwn(collectorDrivers,p.driver) || !clean(p.adapter,80) ||
      !whole(p.port,65535) || !whole(p.interval,86400) || !validProfile(p.mappings)) return false;
  if (Object.values(p.mappings).some(b => !b || Object.keys(b).some(k => !["oid","scale","values"].includes(k)))) return false;
  if (snmpDriver(p.driver)) return !p.transport && !p.adapter && Object.keys(p.mappings).length > 0;
  if (Object.keys(p.mappings).length || p.port !== null) return false;
  return p.driver === "attendance" ? p.transport === null && p.interval === null && !!p.adapter
    : typeof p.transport === "string" && Object.hasOwn(transports,p.transport) && !p.adapter;
}
