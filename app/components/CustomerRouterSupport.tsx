import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRevalidator } from "react-router";
import { ClientRemoteIpLink } from "./ClientNetworkDetails";
import { useUiLanguage } from "../lib/use-ui-language";

type Settings = { enabled: boolean | number; batch_size: number; concurrency: number; job_ttl_seconds: number; batch_window_seconds: number };
type Connector = { id: string | number; name: string; node_id: number | string; acs_url: string; enabled: boolean | number; has_credentials: boolean };
type Profile = { connector_id: string | number; acs_device_id: string; expected_serial: string; expected_manufacturer: string; expected_product_class?: string; ssid_path?: string; password_path?: string; verified_at?: string | null; capability_current?: boolean; capabilities?: { reboot?: boolean; wifi?: boolean }; enabled: boolean | number };
type Device = { customer_id: number; customer_name: string; customer_code: string; pppoe_username: string; inventory_id: number; brand: string; model: string; serial_number: string; firmware_version: string; branch_id: number | null; pop_id: number | null; live_pppoe_ip?: string | null; ip_state?: string; profile: Profile | null };
type Job = { id: number | string; batch_id: string; operation: string; status: string; result_state?: string; customer_name?: string; customer_id: number; inventory_id: number; created_at?: string | number; updated_at?: string | number; created_ms?: number; finished_ms?: number | null; error?: string; result?: { state?: string; message?: string; error?: string } | null };
type BatchCounts = { pending: number; running: number; verified: number; acknowledged: number; uncertain: number; failed: number; expired: number; cancelled: number; preview: number };
type Batch = { id: string; operation: string; state: string; target_count: number; created_ms: number; queued_ms?: number | null; job_expires_ms?: number | null; counts: BatchCounts };
type Preview = { id: string; count: number; eligible: number; skipped: number; total: number; reasons: { reason: string; count: number }[]; expires_ms: number; batch_window_seconds: number; job_ttl_seconds: number };
type SupportState = {
  ok: boolean; enabled: boolean; canManage: boolean; canConfigure: boolean; settings: Settings;
  connectors: Connector[]; nodes: { id: number | string; name: string; pop_id: number | null; enabled: boolean | number; enrolled: boolean | number }[];
  branches: { id: number; name: string }[]; pops: { id: number; name: string; branch_id: number }[];
  rows: Device[]; jobs: Job[]; batches?: Batch[]; page: number; total: number; page_size: number;
  pagination?: { page: number; page_size: number; total: number; total_pages: number };
};
type Selection = { mode: "selected" | "branch" | "pop" | "all"; customer_ids?: number[]; inventory_ids?: number[]; branch_id?: number; pop_id?: number };
const endpoint = "/api/customer-router-support";
const operationLabel = (operation: string, bn: boolean) => operation === "cpe-reboot" ? (bn ? "রাউটার রিস্টার্ট" : "Router restart") : operation === "cpe-wifi" ? (bn ? "Wi-Fi পরিবর্তন" : "Wi-Fi change") : (bn ? "সংযোগ যাচাই" : "Connection check");
const time = (value?: string | number | null) => {
  if (value == null || value === "") return "—";
  const parsed = typeof value === "number" ? value : Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value.replace(" ", "T") + "Z");
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }) : "—";
};
async function request<T>(url: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const parsed: unknown = await response.json().catch(() => null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unable to read the server response");
  const data = parsed as Record<string, unknown>;
  if (!response.ok || data.ok === false || data.success === false) throw new Error(typeof data.error === "string" ? data.error : "Request could not be completed");
  return data as T;
}

/** GET reads ERP records only; explicit checks queue immediately, writes require a confirmed preview. */
export function CustomerRouterSupport() {
  const { language } = useUiLanguage(), bn = language === "bn";
  const [data, setData] = useState<SupportState | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [q, setQ] = useState(""), [search, setSearch] = useState("");
  const [branch, setBranch] = useState(""), [pop, setPop] = useState(""), [page, setPage] = useState(1), [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<number[]>([]), [scope, setScope] = useState<Selection["mode"]>("selected");
  const [preview, setPreview] = useState<{ value: Preview; operation: string } | null>(null), [confirmed, setConfirmed] = useState(false);
  const [wifiDevice, setWifiDevice] = useState<number | null>(null), [profileDevice, setProfileDevice] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const dialog = useRef<HTMLDialogElement>(null), previewTrigger = useRef<HTMLElement | null>(null);
  const reload = () => setRevision(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ view: "state", q: search, page: String(page), page_size: "25" });
    if (branch) query.set("branch_id", branch);
    if (pop) query.set("pop_id", pop);
    setLoading(true); setError("");
    request<SupportState>(endpoint + "?" + query, undefined, controller.signal)
      .then(value => { setData(value); setSelected(current => current.filter(id => value.rows?.some(row => row.inventory_id === id))); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load router support"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [search, branch, pop, page, revision]);
  useEffect(() => {
    setPreview(null); setConfirmed(false); setSelected([]); setWifiDevice(null); setProfileDevice(null);
  }, [search, branch, pop, page]);
  useEffect(() => {
    if (!preview) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    return () => clearInterval(timer);
  }, [preview]);
  const closePreview = () => { setPreview(null); setConfirmed(false); requestAnimationFrame(() => previewTrigger.current?.focus()); };
  const mutate = useCallback(async (body: Record<string, unknown>) => {
    setBusy(true); setError(""); setNotice("");
    try { return await request<Record<string, unknown>>(endpoint, body); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Request failed"); return null; }
    finally { setBusy(false); }
  }, []);
  const chosen = (device?: Device): Selection => {
    if (device) return { mode: "selected", inventory_ids: [device.inventory_id], customer_ids: [device.customer_id] };
    if (scope === "branch") return { mode: scope, branch_id: Number(branch) };
    if (scope === "pop") return { mode: scope, pop_id: Number(pop) };
    if (scope === "all") return { mode: scope };
    const rows = (data?.rows ?? []).filter(row => selected.includes(row.inventory_id));
    return { mode: "selected", inventory_ids: selected, customer_ids: [...new Set(rows.map(row => row.customer_id))] };
  };
  async function prepare(operation: string, device?: Device, wifi?: { ssid?: string; password?: string }) {
    previewTrigger.current = document.activeElement as HTMLElement | null;
    setPreview(null); setConfirmed(false);
    const result = await mutate({ op: "preview", operation, selection: chosen(device), ...(wifi ? { wifi } : {}) });
    if (result?.preview) {
      const value = result.preview as Preview;
      if (operation === "cpe-inspect" && value.eligible > 0) {
        const queued = await mutate({ op: "enqueue", preview_id: value.id, confirmed_count: value.eligible });
        if (queued) { setNotice(bn ? "সংযোগ পরীক্ষা সারিতে যোগ হয়েছে। ফলাফল Command history-তে দেখুন।" : "Connection check queued. Check Command history for the actual result."); reload(); }
      } else setPreview({ value, operation });
    }
  }
  async function enqueue() {
    if (!preview || !confirmed || now >= preview.value.expires_ms) return;
    const result = await mutate({ op: "enqueue", preview_id: preview.value.id, confirmed_count: preview.value.eligible });
    if (result) { closePreview(); setSelected([]); setNotice(bn ? "কাজ সারিতে যোগ হয়েছে। ফলাফল Command history-তে দেখুন।" : "Work queued. Check Command history for the actual result."); reload(); }
  }
  async function saveProfile(event: FormEvent<HTMLFormElement>, device: Device) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    const result = await mutate({ op: "save-profile", inventory_id: device.inventory_id, connector_id: String(form.get("connector_id") ?? ""),
      acs_device_id: String(form.get("acs_device_id") ?? "").trim(), expected_serial: String(form.get("expected_serial") ?? "").trim(),
      expected_manufacturer: String(form.get("expected_manufacturer") ?? ""), expected_product_class: String(form.get("expected_product_class") ?? "").trim(),
      ssid_path: String(form.get("ssid_path") ?? "").trim(), password_path: String(form.get("password_path") ?? "").trim(), enabled: form.get("enabled") === "on" });
    if (result) { setProfileDevice(null); setNotice(bn ? "ডিভাইসের সেটিংস সেভ হয়েছে। পরিচয় যাচাই করতে সংযোগ পরীক্ষা করুন।" : "Device settings saved. Run a connection check to verify its identity."); reload(); }
  }
  async function cancelBatch(batchId: string) {
    const result = await mutate({ op: "cancel", batch_id: batchId });
    if (result) { setNotice(bn ? "এই ব্যাচের অপেক্ষমাণ কাজ বাতিল হয়েছে।" : "Pending work in this batch has been cancelled."); reload(); }
  }
  const batchLabels: { key: keyof BatchCounts; label: string }[] = [
    { key: "pending", label: bn ? "অপেক্ষমাণ" : "Pending" }, { key: "running", label: bn ? "চলমান" : "Running" },
    { key: "verified", label: bn ? "যাচাইকৃত" : "Verified" }, { key: "acknowledged", label: bn ? "গৃহীত" : "Acknowledged" },
    { key: "uncertain", label: bn ? "নিশ্চিত নয়" : "Unconfirmed" }, { key: "failed", label: bn ? "ব্যর্থ" : "Failed" },
    { key: "expired", label: bn ? "মেয়াদ শেষ" : "Expired" }, { key: "cancelled", label: bn ? "বাতিল" : "Cancelled" },
  ];
  const rows = data?.rows ?? [], jobs = data?.jobs ?? [], batches = data?.batches ?? [], total = data?.pagination?.total ?? data?.total ?? 0;
  const pages = data?.pagination?.total_pages ?? Math.max(1, Math.ceil(total / (data?.page_size || 25)));
  const invalidScope = scope === "selected" ? !selected.length : scope === "branch" ? !branch : scope === "pop" ? !pop : false;
  return <section className="crs-workspace" data-menu-key="customer-router-support" aria-label={bn ? "গ্রাহকের রাউটার সাপোর্ট" : "Customer router support"}>
    <header className="crs-heading"><div><h2>{bn ? "রাউটার সাপোর্ট" : "Router Support"}</h2><p>{bn ? "TP-Link ও Tenda · গ্রাহক বেছে সংযোগ, Wi-Fi ও রিস্টার্ট পরিচালনা করুন।" : "TP-Link and Tenda · Manage connections, Wi-Fi and restarts for the selected customer."}</p></div><button type="button" onClick={reload} disabled={busy || loading} data-menu-key="router-support-refresh">{bn ? "তালিকা রিফ্রেশ" : "Refresh records"}</button></header>
    {error && <p role="alert" className="crs-error">{error}</p>}{notice && <p role="status" className="crs-notice">{notice}</p>}
    {!data && loading && <p role="status">{bn ? "তালিকা লোড হচ্ছে…" : "Loading router records…"}</p>}
    {data && !data.enabled && <p role="status">{bn ? "রাউটার সাপোর্ট বন্ধ আছে।" : "Router Support is OFF."}{data.canConfigure && <> <a href="/settings/network-connectors">{bn ? "সেটিংস খুলুন" : "Open settings"}</a></>}</p>}
    {data?.enabled && <>
      <form className="crs-filters" onSubmit={event => { event.preventDefault(); setSearch(q.trim()); setPage(1); }}>
        <label>{bn ? "গ্রাহক খুঁজুন" : "Find customer"}<input value={q} onChange={event => setQ(event.target.value)} placeholder={bn ? "নাম, কোড বা PPPoE" : "Name, code or PPPoE"} maxLength={120}/></label>
        <label>{bn ? "শাখা" : "Branch"}<select value={branch} onChange={event => { setBranch(event.target.value); setPop(""); setPage(1); }}><option value="">{bn ? "সব অনুমোদিত শাখা" : "All permitted branches"}</option>{data.branches?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>POP<select value={pop} onChange={event => { setPop(event.target.value); setPage(1); }}><option value="">{bn ? "সব অনুমোদিত POP" : "All permitted POPs"}</option>{data.pops?.filter(item => !branch || item.branch_id === Number(branch)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button type="submit" disabled={loading || busy}>{bn ? "খুঁজুন" : "Search"}</button>
      </form>
      <div className="crs-summary"><strong>{total.toLocaleString()} {bn ? "রাউটার" : "routers"}</strong><span>{selected.length} {bn ? "নির্বাচিত" : "selected"}</span><span>{bn ? "তালিকা খোলায় রাউটারে কোনো কমান্ড যায় না।" : "Opening this list sends no command to a router."}</span></div>
      {data.canManage && <div className="crs-bulk" data-menu-key="router-support-bulk">
        <label>{bn ? "রিস্টার্টের পরিধি" : "Restart scope"}<select value={scope} onChange={event => { setScope(event.target.value as Selection["mode"]); closePreview(); }}><option value="selected">{bn ? "নির্বাচিত রাউটার" : "Selected routers"}</option><option value="branch">{bn ? "নির্বাচিত শাখা" : "Selected branch"}</option><option value="pop">{bn ? "নির্বাচিত POP" : "Selected POP"}</option><option value="all">{bn ? "আমার সব অনুমোদিত রাউটার" : "All my permitted routers"}</option></select></label>
        <button type="button" disabled={busy || loading || invalidScope} onClick={() => void prepare("cpe-reboot")}>{bn ? "রিস্টার্টের তালিকা দেখুন" : "Preview restart"}</button>
        <small>{bn ? "শাখা, POP ও সব রাউটার নির্বাচন পুরো অনুমোদিত তালিকায় প্রযোজ্য।" : "Branch, POP and All include the full permitted scope across pages."}</small>
      </div>}
      <div className="crs-table-wrap"><table className="crs-table"><thead><tr>{data.canManage && <th><input type="checkbox" aria-label={bn ? "এই পৃষ্ঠার সব রাউটার নির্বাচন" : "Select this page"} checked={rows.length > 0 && rows.every(row => selected.includes(row.inventory_id))} onChange={event => { setSelected(event.target.checked ? rows.map(row => row.inventory_id) : []); closePreview(); }}/></th>}<th>{bn ? "গ্রাহক" : "Customer"}</th><th>{bn ? "রাউটার" : "Router"}</th><th>{bn ? "বর্তমান IP" : "Current IP"}</th><th>{bn ? "ম্যানেজমেন্ট" : "Management"}</th><th>{bn ? "কাজ" : "Actions"}</th></tr></thead><tbody>
        {rows.map(device => <tr key={device.inventory_id} data-router-inventory={device.inventory_id}>{data.canManage && <td data-label={bn ? "নির্বাচন" : "Select"}><input type="checkbox" aria-label={(bn ? "নির্বাচন " : "Select ") + device.customer_name} checked={selected.includes(device.inventory_id)} onChange={event => { setSelected(current => event.target.checked ? [...current, device.inventory_id] : current.filter(id => id !== device.inventory_id)); closePreview(); }}/></td>}
          <td data-label={bn ? "গ্রাহক" : "Customer"}><a href={"/customers/" + device.customer_id}><strong>{device.customer_name}</strong></a><small>{device.customer_code || "—"} · {device.pppoe_username || "—"}</small></td>
          <td data-label={bn ? "রাউটার" : "Router"}><strong>{device.brand || "—"} {device.model}</strong><small>{device.serial_number || (bn ? "সিরিয়াল নেই" : "No serial")}</small><small>{device.firmware_version || "—"}</small></td>
          <td data-label={bn ? "বর্তমান IP" : "Current IP"}><ClientRemoteIpLink ip={device.live_pppoe_ip} state={device.ip_state}/><small>{device.ip_state || "unavailable"}</small></td>
          <td data-label={bn ? "ম্যানেজমেন্ট" : "Management"}><span className={"crs-pill " + (device.profile?.capability_current ? "crs-good" : "")}>{!device.profile ? (bn ? "সেটআপ প্রয়োজন" : "Setup needed") : !device.profile.enabled ? "OFF" : device.profile.capability_current ? (bn ? "পরিচয় যাচাইকৃত" : "Identity verified") : device.profile.verified_at ? (bn ? "আবার যাচাই প্রয়োজন" : "Recheck required") : (bn ? "পরিচয় যাচাই বাকি" : "Identity pending")}</span>{device.profile?.verified_at && <small>{time(device.profile.verified_at)}</small>}</td>
          <td data-label={bn ? "কাজ" : "Actions"}><div className="crs-actions">
            {data.canManage && device.profile?.enabled && <><button type="button" disabled={busy} onClick={() => void prepare("cpe-inspect", device)}>{bn ? "সংযোগ পরীক্ষা" : "Check connection"}</button><button type="button" disabled={busy || !device.profile.capability_current || !device.profile.capabilities?.reboot} onClick={() => void prepare("cpe-reboot", device)}>{bn ? "রিস্টার্ট" : "Restart"}</button><button type="button" disabled={busy || !device.profile.capability_current || !device.profile.capabilities?.wifi} onClick={() => setWifiDevice(current => current === device.inventory_id ? null : device.inventory_id)}>{bn ? "Wi-Fi পরিবর্তন" : "Change Wi-Fi"}</button></>}
            {data.canConfigure && <button type="button" onClick={() => setProfileDevice(current => current === device.inventory_id ? null : device.inventory_id)}>{bn ? "সেটআপ" : "Setup"}</button>}
          </div>
          {wifiDevice === device.inventory_id && data.canManage && <form className="crs-inline-form" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget), wifi = { ssid: String(values.get("ssid") ?? "").trim() || undefined, password: String(values.get("password") ?? "") || undefined }; event.currentTarget.reset(); setWifiDevice(null); void prepare("cpe-wifi", device, wifi); }}>
            <label>SSID<input name="ssid" maxLength={32} autoComplete="off" placeholder={bn ? "নাম অপরিবর্তিত রাখতে খালি রাখুন" : "Leave blank to keep the name"}/></label><label>{bn ? "নতুন Wi-Fi পাসওয়ার্ড" : "New Wi-Fi password"}<input name="password" type="password" minLength={8} maxLength={63} autoComplete="new-password" required/></label><p>{bn ? "পরিবর্তনের পর Wi-Fi ডিভাইসগুলোকে নতুন পাসওয়ার্ডে যুক্ত করতে হবে।" : "Wi-Fi devices will need the new password after this change."}</p><button type="submit" disabled={busy}>{bn ? "পরিবর্তন পর্যালোচনা" : "Review Wi-Fi change"}</button><button type="button" onClick={() => setWifiDevice(null)}>{bn ? "বাতিল" : "Cancel"}</button>
          </form>}
          {profileDevice === device.inventory_id && data.canConfigure && <form className="crs-inline-form" onSubmit={event => void saveProfile(event, device)}>
            <h3>{bn ? "রাউটারের পরিচয় ও সংযোগ" : "Device identity and connection"}</h3>
            <label>{bn ? "সংযোগ" : "Connector"}<select name="connector_id" defaultValue={device.profile?.connector_id ?? ""} required><option value="">{bn ? "বেছে নিন" : "Select connector"}</option>{data.connectors?.filter(item => item.enabled).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>{bn ? "নির্মাতা" : "Manufacturer"}<select name="expected_manufacturer" defaultValue={device.profile?.expected_manufacturer || (/tenda/i.test(device.brand) ? "Tenda" : "TP-Link")}><option>TP-Link</option><option>Tenda</option></select></label>
            <label>ACS device ID<input name="acs_device_id" defaultValue={device.profile?.acs_device_id ?? ""} required maxLength={512}/></label>
            <label>{bn ? "প্রত্যাশিত সিরিয়াল" : "Expected serial"}<input name="expected_serial" defaultValue={device.profile?.expected_serial ?? device.serial_number ?? ""} required maxLength={160}/></label>
            <label>{bn ? "Product class / মডেল পরিচয়" : "Product class / model identity"}<input name="expected_product_class" defaultValue={device.profile?.expected_product_class ?? ""} maxLength={160}/></label>
            <details><summary>{bn ? "Wi-Fi parameter mapping" : "Wi-Fi parameter mapping"}</summary><p>{bn ? "রাউটারের সমর্থিত parameter path দিন। সংযোগ পরীক্ষায় লেখার অনুমতি যাচাই হবে।" : "Use the parameter paths supported by this device. A connection check verifies write capability."}</p><label>SSID path<input name="ssid_path" defaultValue={device.profile?.ssid_path ?? ""} maxLength={240}/></label><label>Password path<input name="password_path" defaultValue={device.profile?.password_path ?? ""} maxLength={240}/></label></details>
            <label className="crs-check"><input type="checkbox" name="enabled" defaultChecked={device.profile ? !!device.profile.enabled : true}/>{bn ? "এই রাউটার ম্যানেজমেন্ট চালু" : "Enable management for this router"}</label>
            <button type="submit" disabled={busy}>{bn ? "সেভ করুন" : "Save device settings"}</button><button type="button" onClick={() => setProfileDevice(null)}>{bn ? "বাতিল" : "Cancel"}</button>
          </form>}</td></tr>)}
        {!rows.length && <tr><td colSpan={data.canManage ? 6 : 5}>{loading ? (bn ? "লোড হচ্ছে…" : "Loading…") : (bn ? "এই পরিধিতে কোনো রাউটার পাওয়া যায়নি।" : "No routers in this scope.")}</td></tr>}
      </tbody></table></div>
      <nav className="crs-pagination" aria-label={bn ? "রাউটারের পৃষ্ঠা" : "Router pages"}><button type="button" disabled={page <= 1 || loading || busy} onClick={() => setPage(value => value - 1)}>{bn ? "আগের" : "Previous"}</button><span>{page} / {pages}</span><button type="button" disabled={page >= pages || loading || busy} onClick={() => setPage(value => value + 1)}>{bn ? "পরের" : "Next"}</button></nav>
      <section className="crs-history" data-menu-key="router-support-history"><h3>{bn ? "কমান্ডের ইতিহাস" : "Command history"}</h3><p>{bn ? "ব্যাচের হিসাবে আপনার বর্তমান অনুমোদিত পরিধির সব কাজ অন্তর্ভুক্ত। গৃহীত মানে রাউটার কমান্ড গ্রহণ করেছে; কাজের ফল যাচাইকৃত হওয়া আলাদা।" : "Batch totals cover every target in your current permitted scope. Acknowledged means the router accepted the command; verification of the result is separate."}</p>
        <h4>{bn ? "ব্যাচের অগ্রগতি" : "Batch progress"}</h4>
        {!batches.length && <p>{bn ? "এখনো কোনো ব্যাচ নেই।" : "No batches yet."}</p>}
        {batches.map(batch => <article className="crs-batch" key={batch.id} data-router-batch={batch.id}>
          <div><strong>{operationLabel(batch.operation, bn)}</strong><span>{batch.target_count.toLocaleString()} {bn ? "রাউটার" : "routers"} · {batch.state}</span><small>{time(batch.queued_ms || batch.created_ms)}</small>{batch.job_expires_ms && <small>{bn ? "ব্যাচের মেয়াদ শেষ" : "Batch window ends"}: {time(batch.job_expires_ms)}</small>}</div>
          {data.canManage && batch.state === "queued" && batch.counts.pending > 0 && <button type="button" disabled={busy} onClick={() => void cancelBatch(batch.id)}>{bn ? "ব্যাচের অপেক্ষমাণ কাজ বাতিল" : "Cancel pending batch"}</button>}
          <dl className="crs-batch-counts">{batchLabels.map(item => <div key={item.key}><dt>{item.label}</dt><dd>{(batch.counts[item.key] || 0).toLocaleString()}</dd></div>)}{batch.counts.preview > 0 && <div><dt>{bn ? "নিশ্চিতকরণ বাকি" : "Awaiting confirmation"}</dt><dd>{batch.counts.preview.toLocaleString()}</dd></div>}</dl>
        </article>)}
        <h4>{bn ? "সাম্প্রতিক কাজ (সর্বোচ্চ ১০০টি)" : "Recent commands (up to 100)"}</h4>
        {!jobs.length && <p>{bn ? "এখনো কোনো কাজ নেই।" : "No commands yet."}</p>}
        {jobs.map(job => <article key={job.id}><div><strong>{operationLabel(job.operation, bn)}</strong><span>{job.customer_name || "#" + job.customer_id}</span><small>{time(job.finished_ms || job.updated_at || job.created_ms || job.created_at)}</small></div><span className="crs-pill">{job.result_state || job.result?.state || job.status}</span>{(job.error || job.result?.message || job.result?.error) && <p>{job.error || job.result?.message || job.result?.error}</p>}</article>)}
      </section>
    </>}
    {preview && <dialog className="crs-confirm" ref={dialog} aria-labelledby="router-preview-title" onCancel={event => { event.preventDefault(); if (!busy) closePreview(); }}>
      <h3 id="router-preview-title">{operationLabel(preview.operation, bn)} · {bn ? "পর্যালোচনা" : "Review"}</h3>
      <p><strong className="crs-preview-count">{preview.value.eligible}</strong> {bn ? "রাউটারের জন্য কাজ সারিতে যাবে" : "routers eligible to queue"}</p>
      <dl className="crs-preview-totals"><div><dt>{bn ? "মোট পর্যালোচিত" : "Reviewed"}</dt><dd>{preview.value.total}</dd></div><div><dt>{bn ? "যোগ্য" : "Eligible"}</dt><dd>{preview.value.eligible}</dd></div><div><dt>{bn ? "বাদ" : "Skipped"}</dt><dd>{preview.value.skipped}</dd></div></dl>
      {preview.value.reasons?.length > 0 && <ul>{preview.value.reasons.map(item => <li key={item.reason}>{item.reason}: {item.count}</li>)}</ul>}
      <p>{preview.operation === "cpe-reboot" ? (bn ? "রিস্টার্টের সময় এসব গ্রাহকের ইন্টারনেট সাময়িক বন্ধ থাকবে।" : "These customers will briefly lose connectivity while their routers restart.") : preview.operation === "cpe-wifi" ? (bn ? "Wi-Fi ডিভাইসগুলোকে নতুন সেটিংস দিয়ে পুনরায় যুক্ত করতে হবে।" : "Wi-Fi devices will need to reconnect with the new settings.") : (bn ? "ডিভাইসের পরিচয় ও সমর্থিত সুবিধা যাচাই হবে।" : "The device identity and supported operations will be checked.")}</p>
      <p className="crs-preview-window">{bn ? `কাজ ধাপে ধাপে চলবে। পুরো ব্যাচের মেয়াদ ${preview.value.batch_window_seconds} সেকেন্ড; প্রতিটি কাজ শুরুর পর সর্বোচ্চ ${preview.value.job_ttl_seconds} সেকেন্ড, ব্যাচের মেয়াদের মধ্যে। মেয়াদ শেষে বাকি কাজ শুরু হবে না। অনিশ্চিত ও মেয়াদোত্তীর্ণ ফল ইতিহাসে দেখা যাবে।` : `Work runs progressively. The batch window is ${preview.value.batch_window_seconds} seconds; each claimed job has up to ${preview.value.job_ttl_seconds} seconds within that window. Remaining work will not start after the batch window expires. Unconfirmed and expired results remain in history.`}</p>
      <p>{bn ? "প্রিভিউর মেয়াদ" : "Preview valid until"}: {time(preview.value.expires_ms)}</p>
      {now >= preview.value.expires_ms ? <p role="alert">{bn ? "প্রিভিউর মেয়াদ শেষ। আবার তালিকা পর্যালোচনা করুন।" : "This preview has expired. Review the scope again."}</p> : <label className="crs-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={busy || !preview.value.eligible}/>{bn ? `আমি ${preview.value.eligible}টি রাউটারের পরিধি পর্যালোচনা করেছি` : `I reviewed the scope of ${preview.value.eligible} routers`}</label>}
      <div className="crs-actions"><button type="button" onClick={() => void enqueue()} disabled={busy || !confirmed || !preview.value.eligible || now >= preview.value.expires_ms}>{bn ? "নিশ্চিত করে সারিতে দিন" : "Confirm and queue"}</button><button type="button" onClick={closePreview} disabled={busy}>{bn ? "বাতিল" : "Cancel"}</button></div>
      {error && <p role="alert" className="crs-error">{error}</p>}
    </dialog>}
  </section>;
}

/** Global setup remains separate from the existing customer assistant settings. */
export function CustomerRouterSupportSettings() {
  const { language } = useUiLanguage(), bn = language === "bn", revalidator = useRevalidator();
  const [data, setData] = useState<SupportState | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false), [revision, setRevision] = useState(0), [connectorId, setConnectorId] = useState("");
  useEffect(() => { const controller = new AbortController(); request<SupportState>(endpoint + "?view=state&page_size=1", undefined, controller.signal).then(setData).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Settings unavailable"); }); return () => controller.abort(); }, [revision]);
  async function save(body: Record<string, unknown>) {
    setBusy(true); setError(""); setNotice("");
    try { await request(endpoint, body); setNotice(bn ? "সেটিংস সেভ হয়েছে।" : "Settings saved."); setRevision(value => value + 1); void revalidator.revalidate(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Settings could not be saved"); }
    finally { setBusy(false); }
  }
  function saveConnector(event: FormEvent<HTMLFormElement>, existing?: Connector) {
    event.preventDefault();
    const f = new FormData(event.currentTarget), username = String(f.get("username") ?? ""), password = String(f.get("password") ?? "");
    const passwordInput = event.currentTarget.elements.namedItem("password");
    if (passwordInput instanceof HTMLInputElement) passwordInput.value = "";
    if (Boolean(username) !== Boolean(password) || (!existing?.has_credentials && (!username || !password))) {
      setError(bn ? "ACS ব্যবহারকারীর নাম ও পাসওয়ার্ড একসঙ্গে দিন।" : "Enter both the ACS username and password to save new credentials.");
      return;
    }
    void save({ op: "save-connector", ...(existing ? { id: existing.id } : {}), name: String(f.get("name") ?? "").trim(),
      node_id: f.get("node_id"), acs_url: String(f.get("acs_url") ?? "").trim(), enabled: f.get("enabled") === "on",
      ...(username && password ? { username, password } : {}) });
  }
  if (data && !data.canConfigure) return null;
  const connector = data?.connectors?.find(item => String(item.id) === connectorId);
  return <section className="crs-settings" data-menu-key="router-support-settings"><h2>{bn ? "রাউটার সাপোর্ট সেটিংস" : "Router Support settings"}</h2>
    {error && <p role="alert" className="crs-error">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!data && <p role="status">{bn ? "সেটিংস লোড হচ্ছে…" : "Loading settings…"}</p>}
    {data?.canConfigure && <>
      <form key={JSON.stringify(data.settings)} className="crs-settings-grid" onSubmit={event => { event.preventDefault(); const f = new FormData(event.currentTarget); void save({ op: "save-settings", enabled: f.get("enabled") === "on", batch_size: Number(f.get("batch_size")), concurrency: Number(f.get("concurrency")), job_ttl_seconds: Number(f.get("job_ttl_seconds")), batch_window_seconds: Number(f.get("batch_window_seconds")) }); }}>
        <label className="crs-check"><input type="checkbox" name="enabled" defaultChecked={!!data.settings.enabled}/>{bn ? "রাউটার সাপোর্ট চালু" : "Enable Router Support"}</label>
        <label>{bn ? "এক দফায় পাঠানোর সীমা" : "Dispatch group size"}<input name="batch_size" type="number" min={1} max={1000} required defaultValue={data.settings.batch_size}/></label>
        <label>{bn ? "একসঙ্গে চলা কাজ" : "Concurrent jobs"}<input name="concurrency" type="number" min={1} max={10} required defaultValue={data.settings.concurrency}/></label>
        <label>{bn ? "কাজের মেয়াদ (সেকেন্ড)" : "Job expiry (seconds)"}<input name="job_ttl_seconds" type="number" min={60} max={3600} required defaultValue={data.settings.job_ttl_seconds}/></label>
        <label>{bn ? "সম্পূর্ণ ব্যাচের মেয়াদ (সেকেন্ড)" : "Batch window (seconds)"}<input name="batch_window_seconds" type="number" min={300} max={86400} required defaultValue={data.settings.batch_window_seconds}/></label>
        <button type="submit" disabled={busy}>{bn ? "সাপোর্ট সেটিংস সেভ" : "Save support settings"}</button>
      </form>
      <h3>{bn ? "ACS ও Collector সংযোগ" : "ACS and Collector connection"}</h3><p>{bn ? "ইতিমধ্যে এনরোল করা Collector ও আপনার ACS-এর ঠিকানা দিন। সংরক্ষণ করলেই কোনো রাউটারে কমান্ড যায় না।" : "Choose an enrolled Collector and your ACS address. Saving a connection does not send a router command."}</p>
      <label>{bn ? "সংরক্ষিত সংযোগ" : "Saved connection"}<select value={connectorId} onChange={event => setConnectorId(event.target.value)}><option value="">{bn ? "নতুন সংযোগ" : "New connection"}</option>{data.connectors?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <form key={connectorId + ":" + revision} className="crs-settings-grid" onSubmit={event => saveConnector(event, connector)}>
        <label>{bn ? "সংযোগের নাম" : "Connection name"}<input name="name" maxLength={80} required defaultValue={connector?.name ?? ""}/></label>
        <label>Collector<select name="node_id" required defaultValue={connector?.node_id ?? ""}><option value="">{bn ? "বেছে নিন" : "Select Collector"}</option>{data.nodes?.filter(item => item.enabled && item.enrolled).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>ACS URL<input name="acs_url" type="url" required maxLength={1000} defaultValue={connector?.acs_url ?? ""}/></label>
        <label>{bn ? "ACS ব্যবহারকারীর নাম" : "ACS username"}<input name="username" autoComplete="off" maxLength={200} required={!connector?.has_credentials}/></label>
        <label>{bn ? "ACS পাসওয়ার্ড" : "ACS password"}<input name="password" type="password" autoComplete="new-password" maxLength={512} required={!connector?.has_credentials}/></label>
        {connector?.has_credentials && <p>{bn ? "পাসওয়ার্ড সংরক্ষিত আছে। অপরিবর্তিত রাখতে login ঘরগুলো খালি রাখুন।" : "Credentials are saved. Leave login fields blank to keep them."}</p>}
        <label className="crs-check"><input type="checkbox" name="enabled" defaultChecked={connector ? !!connector.enabled : true}/>{bn ? "সংযোগ চালু" : "Enable connection"}</label>
        <button type="submit" disabled={busy}>{bn ? "সংযোগ সেভ" : "Save connection"}</button>
      </form>
    </>}
  </section>;
}
