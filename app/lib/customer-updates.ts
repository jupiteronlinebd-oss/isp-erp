import { useEffect, useRef, useState } from "react";
import { useNavigation, useRevalidator } from "react-router";

export type CustomerChange = "billing-settings" | "invoice" | "payment" | "package" | "connection";
export type CustomerUpdate = { customerId: number; change: CustomerChange; nonce: string; at: number };
const channelName = "jupiter-customer-updates";
const eventName = "jupiter:customer-updated";
const changes = new Set<CustomerChange>(["billing-settings", "invoice", "payment", "package", "connection"]);

function validUpdate(value: unknown): value is CustomerUpdate {
  if (!value || typeof value !== "object") return false;
  const data = value as CustomerUpdate;
  return Number.isSafeInteger(data.customerId) && data.customerId > 0 && changes.has(data.change)
    && typeof data.nonce === "string" && data.nonce.length <= 100 && Number.isFinite(data.at)
    && Math.abs(Date.now() - data.at) < 120_000;
}

/** Invalidation only: every reader still reloads its authorized server projection. */
export function publishCustomerUpdate(customerId: number, change: CustomerChange): void {
  if (typeof window === "undefined" || !Number.isSafeInteger(customerId) || customerId < 1) return;
  const update: CustomerUpdate = { customerId, change, nonce: crypto.randomUUID(), at: Date.now() };
  window.dispatchEvent(new CustomEvent(eventName, { detail: update }));
  try {
    const channel = new BroadcastChannel(channelName);
    channel.postMessage(update);
    channel.close();
  } catch { /* Storage events support browsers without BroadcastChannel. */ }
  try {
    window.localStorage.setItem(channelName, JSON.stringify(update));
    window.localStorage.removeItem(channelName);
  } catch { /* Same-tab invalidation still works when storage is unavailable. */ }
}

export function subscribeCustomerUpdates(listener: (update: CustomerUpdate) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const seen = new Set<string>();
  const receive = (data: unknown) => {
    if (!validUpdate(data) || seen.has(data.nonce)) return;
    seen.add(data.nonce);
    if (seen.size > 100) seen.delete(seen.values().next().value!);
    listener(data);
  };
  const local = (event: Event) => receive((event as CustomEvent).detail);
  const stored = (event: StorageEvent) => {
    if (event.key !== channelName || !event.newValue) return;
    try { receive(JSON.parse(event.newValue)); } catch { /* Ignore unrelated malformed storage data. */ }
  };
  let channel: BroadcastChannel | undefined;
  try { channel = new BroadcastChannel(channelName); channel.onmessage = event => receive(event.data); } catch {}
  window.addEventListener(eventName, local);
  window.addEventListener("storage", stored);
  return () => {
    channel?.close();
    window.removeEventListener(eventName, local);
    window.removeEventListener("storage", stored);
  };
}

/** One listener in the ERP shell refreshes all currently mounted route loaders. */
export function useCustomerUpdates(enabled = true): void {
  const revalidator = useRevalidator(), navigation = useNavigation();
  const pending = useRef(false), [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => { pending.current = true; setRevision(value => value + 1); };
    const unsubscribe = subscribeCustomerUpdates(refresh);
    const visible = () => { if (pending.current && document.visibilityState === "visible") setRevision(value => value + 1); };
    document.addEventListener("visibilitychange", visible);
    return () => { unsubscribe(); document.removeEventListener("visibilitychange", visible); };
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !pending.current || document.visibilityState !== "visible"
      || navigation.state !== "idle" || revalidator.state !== "idle") return;
    pending.current = false;
    void revalidator.revalidate();
  }, [enabled, revision, navigation.state, revalidator]);
}
