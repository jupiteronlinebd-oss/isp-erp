import { useEffect, useRef, useState } from "react";
import { formatConnectionDuration } from "../lib/connection-duration";

type ClockSubscriber = { tick: (now: number) => void; visible: boolean };
// Register only from browser effects. SSR never starts a clock or shares a
// request's time with another request.
const subscribers = new Map<HTMLElement, ClockSubscriber>();
let timer: number | undefined;
let observer: IntersectionObserver | undefined;

function publishTime() {
 if (document.visibilityState === "hidden") return;
 const now = Date.now();
 for (const subscriber of subscribers.values()) if (subscriber.visible) subscriber.tick(now);
}
function syncClock() {
 const needed = document.visibilityState !== "hidden" && [...subscribers.values()].some(subscriber => subscriber.visible);
 if (needed && timer === undefined) timer = window.setInterval(publishTime, 1000);
 if (!needed && timer !== undefined) { window.clearInterval(timer); timer = undefined; }
}
function visibilityChanged() { syncClock(); publishTime(); }

function subscribeClock(element: HTMLElement, tick: (now: number) => void) {
 if (subscribers.size === 0) {
  document.addEventListener("visibilitychange", visibilityChanged);
  if (typeof IntersectionObserver !== "undefined") {
   const current = new IntersectionObserver(entries => {
    if (observer !== current) return;
    const now = Date.now();
    for (const entry of entries) {
     const subscriber = subscribers.get(entry.target as HTMLElement);
     if (!subscriber) continue;
     subscriber.visible = entry.isIntersecting;
     if (subscriber.visible && document.visibilityState !== "hidden") subscriber.tick(now);
    }
    syncClock();
   });
   observer = current;
  }
 }
 subscribers.set(element, { tick, visible: !observer });
 observer?.observe(element);
 syncClock();
 // A newly visible row must catch up after a background tab or route change.
 if (!observer && document.visibilityState !== "hidden") tick(Date.now());
 return () => {
  observer?.unobserve(element);
  subscribers.delete(element);
  syncClock();
  if (subscribers.size === 0) {
   observer?.disconnect();
   observer = undefined;
   document.removeEventListener("visibilitychange", visibilityChanged);
  }
 };
}

export function ConnectionDuration({ status, since }: {status?: string | null; since?: string | null}) {
 const [now, setNow] = useState(() => Date.now());
 const element = useRef<HTMLSpanElement>(null);
 // Props may change while this row's clock is paused. Use the current render's
 // time so a newly verified transition is not rejected against an old tick.
 const duration = status === "online" || status === "offline" ? formatConnectionDuration(since, Math.max(now, Date.now())) : null;
 const active = duration !== null;
 useEffect(() => {
  if (!active || !element.current) return;
  return subscribeClock(element.current, setNow);
 }, [active, status, since]);
 if (!duration) return null;
 return <span ref={element} aria-label={status === "online" ? "Online duration" : "Offline duration"} style={{display:"block",fontSize:12,fontWeight:800,fontVariantNumeric:"tabular-nums",color:status==="online"?"#15803d":"#dc2626"}}>{duration}</span>;
}
