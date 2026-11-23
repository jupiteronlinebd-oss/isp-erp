const vendors:Array<[string,RegExp]>=[
  ["VSOL",/\bv[-\s]?sol(?:ution)?\b/i],["BDCOM",/\bbdcom\b/i],["C-Data",/\bc[-\s]?data\b/i],
  ["Huawei",/\bhuawei\b|\bsmartax\b/i],["ZTE",/\bzte\b|\bzxa10\b/i],["FiberHome",/\bfiber[-\s]?home\b/i],
  ["TP-Link",/\btp[-\s]?link\b|\bomada\b/i],["Cisco",/\bcisco\b|\bcatalyst\b/i]
];
export function advertisedVendor(identity:string|null,platform:string|null){
  const advertised=[platform,identity].filter(Boolean).join(" ");
  return vendors.find(([,pattern])=>pattern.test(advertised))?.[0]??null;
}
