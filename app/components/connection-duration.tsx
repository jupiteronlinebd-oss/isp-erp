import { useEffect, useState } from "react";
import { formatConnectionDuration } from "../lib/connection-duration";

export function ConnectionDuration({ status, since }: {status?: string | null; since?: string | null}) {
 const [now, setNow] = useState(() => Date.now());
 useEffect(() => {const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer);}, []);
 if (status !== "online" && status !== "offline") return null;
 const duration = formatConnectionDuration(since, now);
 if (!duration) return null;
 return <span aria-label={status === "online" ? "Online duration" : "Offline duration"} style={{display:"block",fontSize:12,fontWeight:800,fontVariantNumeric:"tabular-nums",color:status==="online"?"#15803d":"#dc2626"}}>{duration}</span>;
}
