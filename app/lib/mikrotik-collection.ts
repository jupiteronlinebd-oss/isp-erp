export const collectionFeatures=["discovery","ping","graph","monitoring"] as const;
export type CollectionPolicy=Record<typeof collectionFeatures[number],boolean>;
export const collectionPreset=(enabled:boolean):CollectionPolicy=>({discovery:enabled,ping:enabled,graph:enabled,monitoring:enabled});
export const collectionLabels={discovery:"Auto discovery",ping:"Ping & packet loss",graph:"Live traffic",monitoring:"Router health"} as const;

export function collectionFromForm(form:FormData):CollectionPolicy {
  if(!form.has("collection_fields"))return collectionPreset(!form.has("collection_on") || form.get("collection_on")==="on");
  const policy=collectionPreset(false);
  for(const key of collectionFeatures)policy[key]=form.get("collect_"+key)==="on";
  return policy;
}
