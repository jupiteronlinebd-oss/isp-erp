export const neighborFields = ["interface", "interface-name", "identity", "address", "address6", "mac-address", "platform", "board", "version", "discovered-by"] as const;

export function parseNeighbors(input: unknown) {
  if (!Array.isArray(input)) throw Error("Invalid neighbor table.");
  const result = new Map<string, {key:string; name:string; port:string; remotePort:string; mac:string; address:string; address6:string; platform:string; board:string; version:string; protocols:string[]}>();
  for (const row of input) {
    if (!row || typeof row !== "object") throw Error("Invalid neighbor row.");
    const field = (key:string) => typeof row[key] === "string" ? row[key].trim().slice(0,512) : "";
    const list = (value:unknown) => (Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : []).filter((x):x is string=>typeof x==="string").map(x=>x.trim()).filter(Boolean);
    const port = list(row.interface).sort().join(", ");
    const mac = field("mac-address").toUpperCase(), address = field("address"), address6 = field("address6");
    const name = field("identity"), identifier = mac || address6 || address || name;
    if (!port || !identifier) continue;
    const key = JSON.stringify([port,identifier]);
    const previous = result.get(key);
    const protocols = new Set(previous?.protocols);
    for (const protocol of list(row["discovered-by"])) if (["mndp","lldp","cdp"].includes(protocol.toLowerCase())) protocols.add(protocol.toUpperCase());
    result.set(key,{key,name:name || previous?.name || identifier,port,remotePort:field("interface-name") || previous?.remotePort || "",
      mac,address:address || previous?.address || "",address6:address6 || previous?.address6 || "",
      platform:field("platform") || previous?.platform || "",board:field("board") || previous?.board || "",version:field("version") || previous?.version || "",protocols:[...protocols].sort()});
  }
  return [...result.values()];
}

export type NeighborPage={agent?:boolean;state:{observed_at:string|null;last_attempt:string;available:number}|null;rows:(ReturnType<typeof parseNeighbors>[number]&{seen?:string})[];hasMore:boolean};
