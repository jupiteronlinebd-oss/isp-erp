import { useEffect, useState } from "react";
import type { CollectionPolicy, RouterKind } from "../lib/mikrotik-collection.server";
import { useUiLanguage } from "../lib/use-ui-language";
import {collectionFeatures,collectionLabels} from "../lib/mikrotik-collection";

export function MonitoringFields({title,policy,change,disabled}:{disabled?:boolean;title:string;policy:CollectionPolicy;change:(p:CollectionPolicy)=>void}){
  const {t}=useUiLanguage();
  return <fieldset disabled={disabled} data-section-key="device-monitoring"><legend>{t(title)}</legend>{collectionFeatures.map(k=><label key={k}>
    <input type="checkbox" checked={policy[k]} onChange={e=>change({...policy,[k]:e.target.checked})}/>{t(collectionLabels[k])}
  </label>)}</fieldset>;
}

const features = [
  ["discovery", "Auto discovery", "Router neighbors, ARP and ONU-to-PPPoE mapping"],
  ["ping", "Ping and packet loss", "Gateway and configured target probes"],
  ["graph", "Traffic graph", "Aggregate RX/TX samples"],
  ["monitoring", "Router monitoring", "Health, interface and device status"],
] as const;

export function CollectionPresetField({form}: {form?:string} = {}) {
  const { t } = useUiLanguage();
  return <fieldset className="router-collection-preset"><legend>{t("Monitoring for this router")}</legend>
    <input type="hidden" name="collection_fields" value="1" form={form}/>
    {features.map(([key,title])=><label key={key}><input type="checkbox" defaultChecked form={form} name={"collect_"+key}/>{t(title)}</label>)}
  </fieldset>;
}

type Saved = { policy: CollectionPolicy; version: string | null };

type CollectionReply = (Saved & { success: true; error?: never }) | { success: false; error?: string };

export function RouterCollectionSettings({ kind, id, name, canManage }: {
  kind: RouterKind; id: number; name: string; canManage: boolean;
}) {
  const { t } = useUiLanguage();
  const url = "/api/mikrotik/collection?kind=" + kind + "&id=" + id;
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<CollectionPolicy | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(""); setSaved(null); setDraft(null); setNotice(false);
    async function read() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const body = await response.json() as CollectionReply;
        if (!response.ok || !body.success) throw new Error(body.error || "Unable to load settings");
        if (!controller.signal.aborted) { setSaved(body); setDraft(body.policy); }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load settings");
      }
    }
    void read();
    return () => controller.abort();
  }, [url, reload]);
  async function save() {
    if (!saved || !draft || busy || !canManage) return;
    setBusy(true); setNotice(false); setError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policy: draft, expected: saved.version }) });
      const body = await response.json() as CollectionReply;
      if (!response.ok || !body.success) {
        if ([401,403,404,409].includes(response.status)) { setSaved(null); setDraft(null); }
        throw new Error(body.error || "Unable to save settings");
      }
      setSaved(body); setDraft(body.policy); setNotice(true);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save settings"); }
    finally { setBusy(false); }
  }
  const dirty = draft && saved && features.some(([key]) => draft[key] !== saved.policy[key]);
  return <section className="router-collection-panel" id="router-collection-panel">
    <h3>{t("Collection settings")} · {name} <small>{kind === "telemetry" ? "HTTPS" : t("Inventory")} #{id}</small></h3>
    {error && <p role="alert">{error} <button type="button" onClick={() => setReload(n => n + 1)}>{t("Reload")}</button></p>}
    {!error && !draft && <p role="status">{t("Loading settings")}</p>}
    {draft && <><div className="router-collection-grid">
      {features.map(([key, title, detail]) => <label key={key}>
        <input type="checkbox" role="switch" checked={draft[key]} disabled={!canManage || busy}
          onChange={e => {setDraft({ ...draft, [key]: e.currentTarget.checked }); setNotice(false);}} />
        <span><strong>{t(title)}</strong><small>{t(detail)}</small></span>
      </label>)}
    </div><p>{t("PPPoE commands, accounting and heartbeat run independently. Update older RouterOS v7 scripts to apply these switches on the router.")}</p>
    {canManage && <button type="button" disabled={!dirty || busy} onClick={() => void save()}>{t("Save settings")}</button>}
    {notice && <span role="status"> {t("Settings saved")}</span>}</>}
  </section>;
}
