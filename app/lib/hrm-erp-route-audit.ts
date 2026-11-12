/** Classify only JupiterBD ERP route navigation; never collect other browser URLs. */
export function normalizeErpPagePath(input:unknown):{path:string;module:string}|null{
 if(typeof input!=="string"||input.length>180||!input.startsWith("/")||input.includes("//"))return null;
 const raw=input.split("?")[0].split("#")[0];
 if(raw!=="/"&&!/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\/?$/i.test(raw))return null;
 const pieces=raw.split("/").filter(Boolean);
 if(["api","login","forgot-password","client","invoice","reset-password"].includes(pieces[0]||""))return null;
 const normalized="/"+pieces.map(part=>/^\d+$/.test(part)?":id":part.toLowerCase()).join("/");
 const prefix=pieces[0]||"dashboard";
 const module=prefix==="modules"&&pieces[1]?.startsWith("hrm")?"hrm":prefix==="customers"?"customer":prefix==="billing"?"billing":prefix==="network"?"network":prefix==="security-geofence"?"security":prefix==="staff-permissions"?"security":prefix;
 return{path:normalized,module:module.slice(0,40)};
}
