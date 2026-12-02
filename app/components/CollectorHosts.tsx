import {CollectorSetupGuide} from "./CollectorSetupGuide";
import { useEffect, useRef, useState } from "react";
import { authenticateBrowserPasskey } from "../lib/passkey-browser";
import { hostOperations, instanceProfiles, nodeServices, validAction } from "../lib/collector-operations";
import { useUiLanguage } from "../lib/use-ui-language";

type Host = {
  id: string;
  name: string;
  pop_id: number;
  enabled: number;
  online: number;
  version?:string|null;
  last_seen_at: string | null;
  capabilities: string;
  targets: string;
  metrics: string | null;
};
type Named = { id: number; name: string };
type Board = {
  nodes: Host[];
  actions: { id: string; node_id: string; operation: string; status: string; result: string | null }[];
  releases?: { node_id: string; event: string }[];
  pops: Named[];
  devices: (Named & { pop_id: number })[];
  vaultDownloads: boolean;
};
type Profile = {
  id: number;
  kind: string;
  name: string;
  collection_active: boolean;
  last_ingest_at: string | null;
};
const endpoint = "/api/collector/hosts";
async function json<T>(path: string, options?: RequestInit): Promise<T> {
  const r = await fetch(path, { cache: "no-store", credentials: "same-origin", ...options });
  const data = await r.json();
  if (!r.ok)
    throw Error(
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : "Collector status unavailable",
    );
  return data as T;
}
const stamp = (s: string | null) =>
  s ? new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z").toLocaleString() : "—";
function usePolling<T>(path: string) {
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState(""),
    [seq, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    const req = new AbortController();
    let timer: number | undefined;
    async function read() {
      try {
        const next = await json<T>(path, { signal: req.signal });
        if (active) {
          setData(next);
          setError("");
        }
      } catch {
        if (active) {
          setData(null);
          setError("Collector status unavailable");
        }
      } finally {
        if (active) timer = window.setTimeout(read, 30000);
      }
    }
    void read();
    return () => {
      active = false;
      req.abort();
      window.clearTimeout(timer);
    };
  }, [path, seq]);
  return { data, error, refresh: () => refresh((x) => x + 1) };
}
export async function confirmCollectorAction(action:{op:string;node:string;target:string;pop:number}){
    const send = <T,>(body: object) =>
      json<T>(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...action, ...body }),
      });
      const options = await send<{ challenge: string; rpId: string; credentialId: string }>({
        phase: "challenge",
      });
      const assertion = await authenticateBrowserPasskey(options);
      return await send<{
        id: string;
        enrollment?: string;
        installer_sha256?: string;
        download?: string;
      }>({ phase: "confirm", challenge: options.challenge, assertion });
}
export default function CollectorHosts() {
  const { t } = useUiLanguage();
  const board = usePolling<Board>(endpoint),
    profiles = usePolling<{ profiles: Profile[] }>("/api/collector/evidence");
  const [node, setNode] = useState(""),
    [op, setOp] = useState("start"),
    [target, setTarget] = useState("collector");
  const [name, setName] = useState(""),
    [pop, setPop] = useState("");
  const [pairing, setPairing] = useState("");
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [install, setInstall] = useState<{ command: string; token: string } | null>(null);
  const locked = useRef(false);
  useEffect(() => {
    if (!install) return;
    const timer = window.setTimeout(() => setInstall(null), 600000);
    return () => window.clearTimeout(timer);
  }, [install]);
  const selected = board.data?.nodes.find((n) => n.id === node);
  const metrics = selected?.metrics ? (JSON.parse(selected.metrics) as Record<string, number> | null) : null;
  const caps: string[] = selected ? JSON.parse(selected.capabilities) : [];
  const installed: string[] = selected ? JSON.parse(selected.targets) : [];
  const targets = (action: string) => {
    if (["start", "stop", "restart"].includes(action))
      return nodeServices.filter((id) => installed.includes(id)).map((id) => ({ id, name: id }));
    if (action.startsWith("instance-"))
      return instanceProfiles.filter((id) => installed.includes(id)).map((id) => ({ id, name: id }));
    if (["ping", "traceroute", "port-check"].includes(action))
      return (board.data?.devices ?? [])
        .filter((d) => d.pop_id === selected?.pop_id)
        .map((d) => ({ id: String(d.id), name: d.name }));
    return [{ id: "host", name: "Host" }];
  };
  const serviceActions = ["start", "stop", "restart"].filter((a) => caps.includes(a));
  const operations = hostOperations.filter(
    (a) => a !== "deploy-now" && !serviceActions.includes(a) && caps.includes(a) && targets(a).length > 0,
  );
  async function perform(operation: string, nodeId: string, value: string, popId = 0) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    setInstall(null);
    const action = { op: operation, node: nodeId, target: value, pop: popId };
    try {
      const result=await confirmCollectorAction(action);
      if (result.download && /^[a-f0-9]{64}$/.test(result.download)) {
        const form = document.createElement("form"),
          ticket = document.createElement("input");
        form.method = "post";
        form.action = endpoint;
        ticket.type = "hidden";
        ticket.name = "ticket";
        ticket.value = result.download;
        form.appendChild(ticket);
        document.body.appendChild(form);
        form.submit();
        form.remove();
      } else if (
        result.enrollment &&
        result.installer_sha256 &&
        /^[a-f0-9]{64}$/.test(result.installer_sha256) &&
        /^[a-f0-9-]{36}$/.test(result.id)
      ) {
        const origin = window.location.origin;
        if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) throw Error("HTTPS installation origin required");
        setInstall({
          token: result.enrollment,
          command: `(set -eu; f=$(mktemp); trap 'rm -f -- "$f"' EXIT; curl -fsS '${origin}/downloads/collector-node.py' -o "$f"; printf '%s  %s\\n' '${result.installer_sha256}' "$f" | sha256sum -c -; sudo python3 -I "$f" --install '${origin}' '${result.id}')`,
        });
      } else
        setMessage(
          operation === "pair"
            ? "Oracle host paired"
            : operation === "revoke"
              ? "Node revoked"
              : "Action queued",
        );
      board.refresh();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Action failed");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <CollectorSetupGuide pops={board.data?.pops??[]} enroll={(name,pop)=>confirmCollectorAction({op:"enroll",node:"",target:name,pop})}/>
      <section data-section-key="collector-ingest-status">
        <h2>{t("Collection status")}</h2>
        {profiles.error && <p role="alert">{t(profiles.error)}</p>}
        {profiles.data && (
          <table>
            <thead>
              <tr>
                {["Profile", "Collection setting", "Last accepted ingest"].map((x) => (
                  <th key={x}>{t(x)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {profiles.data.profiles.map((p) => (
                <tr key={p.kind + p.id}>
                  <td>
                    {p.name} ({t(p.kind)})
                  </td>
                  <td>{t(p.collection_active ? "ON" : "OFF")}</td>
                  <td>{p.last_ingest_at ? stamp(p.last_ingest_at) : t("No accepted sample")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section data-section-key="collector-host-management">
        <h2>{t("VPS nodes")}</h2>
        {board.error && <p role="alert">{t(board.error)}</p>}
        {board.data && (
          <>
            {board.data.nodes.length>0&&<table><thead><tr>{["Node name","Status","Last heartbeat","Collector version"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead>
              <tbody>{board.data.nodes.map(n=><tr key={n.id}><td>{n.name}</td><td>{t(!n.enabled?"Revoked":n.online?"Online":n.last_seen_at?"Offline":"Awaiting heartbeat")}</td><td>{stamp(n.last_seen_at)}</td><td><code title={n.version??undefined}>{n.version?.slice(0,12)??"—"}</code></td></tr>)}</tbody></table>}
            {board.data.vaultDownloads && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void perform("vault-download", "", day);
                }}
              >
                <label>
                  {t("Backup date (UTC)")}{" "}
                  <input type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
                </label>
                <button disabled={busy}>{t("Download encrypted SQL backup")}</button>
              </form>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void perform(pairing ? "pair" : "enroll", pairing.trim(), name.trim(), Number(pop));
              }}
            >
              <label>
                {t("Node name")}{" "}
                <input required maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                {t("POP")}{" "}
                <select required value={pop} onChange={(e) => setPop(e.target.value)}>
                  <option value="">{t("Select POP")}</option>
                  {board.data.pops.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Installed Oracle host pairing ID (optional)")}{" "}
                <input
                  value={pairing}
                  maxLength={101}
                  pattern="[a-f0-9\-]{36}\.[a-f0-9]{64}"
                  onChange={(e) => setPairing(e.target.value)}
                />
              </label>
              <button disabled={busy}>
                {t(pairing ? "Pair installed host" : "Create enrollment token")}
              </button>
            </form>
            {install && (
              <aside>
                <p>
                  {t(
                    "Run once in the Ubuntu host console. Enter the token at the hidden prompt within ten minutes.",
                  )}
                </p>
                <pre>{install.command}</pre>
                <label>
                  {t("Enrollment token")}{" "}
                  <input readOnly type="password" autoComplete="off" value={install.token} />
                </label>
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(install.token)
                      .catch(() => setMessage("Select and copy the enrollment token"))
                  }
                >
                  {t("Copy token")}
                </button>{" "}
                <button onClick={() => setInstall(null)}>{t("Dismiss")}</button>
              </aside>
            )}
            <label>
              {t("Host")}{" "}
              <select
                value={node}
                onChange={(e) => {
                  setNode(e.target.value);
                  setOp("");
                  setTarget("");
                }}
              >
                <option value="">{t("Select host")}</option>
                {board.data.nodes
                  .filter((n) => n.enabled)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
              </select>
            </label>
            {selected && (
              <div>
                <p>
                  {t(selected.online ? "Online" : "Awaiting heartbeat")} · {stamp(selected.last_seen_at)}
                </p>
                {metrics && (
                  <dl>
                    {(
                      [
                        ["CPU", "cpu_percent"],
                        ["RAM", "ram_percent"],
                        ["Root disk", "disk_percent"],
                        ["Uptime (seconds)", "uptime_seconds"],
                      ] as const
                    ).map(([label, key]) => (
                      <div key={key}>
                        <dt>{t(label)}</dt>
                        <dd>
                          {metrics[key] === undefined
                            ? t("Unavailable")
                            : metrics[key].toLocaleString() + (key.endsWith("percent") ? "%" : "")}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {!!selected.online &&
                  serviceActions.length > 0 &&
                  nodeServices
                    .filter((service) => installed.includes(service))
                    .map((service) => (
                      <fieldset key={service} data-section-key={`collector-service-${service}`}>
                        <legend>
                          {t(
                            {
                              chr: "MikroTik CHR",
                              collector: "Ubuntu collector service",
                              "messaging-bridge": "WhatsApp / SMS bridge",
                              genieacs: "GenieACS · TR-069 server",
                            }[service],
                          )}
                        </legend>
                        {serviceActions.map((action) => (
                          <button
                            type="button"
                            key={action}
                            disabled={busy}
                            onClick={() => void perform(action, node, service)}
                          >
                            {t(action[0].toUpperCase() + action.slice(1))}
                          </button>
                        ))}
                      </fieldset>
                    ))}
                {(caps.includes("deploy-now") ||
                  board.data.releases?.some((entry) => entry.node_id === node)) && (
                  <section data-section-key="collector-oracle-deployment">
                    <h3>{t("Auto-Deploy")}</h3>
                    {!!selected.online && caps.includes("deploy-now") && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void perform("deploy-now", node, "host")}
                      >
                        {t("Deploy Now")}
                      </button>
                    )}
                    <ol aria-label={t("Release log")}>
                      {board.data.releases
                        ?.filter((entry) => entry.node_id === node)
                        .map(({ event }, index) => {
                          const [, time, sha, stage, outcome, check] = event.split(" ");
                          return (
                            <li key={index}>
                              <time>{stamp(time)}</time> · <code>{sha.slice(0, 9)}</code> · {t(stage)} ·{" "}
                              <strong>{t(outcome)}</strong>
                              {check && <> · {check}</>}
                            </li>
                          );
                        })}
                    </ol>
                  </section>
                )}
                {selected.online && operations.length > 0 ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void perform(op, node, target);
                    }}
                  >
                    <h3>{t("Super Admin maintenance")}</h3>
                    <label>
                      {t("Operation")}{" "}
                      <select
                        required
                        value={op}
                        onChange={(e) => {
                          setOp(e.target.value);
                          setTarget(targets(e.target.value)[0]?.id ?? "");
                        }}
                      >
                        <option value="">{t("Select action")}</option>
                        {operations.map((action) => (
                          <option key={action} value={action}>
                            {t(action)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("Target")}{" "}
                      <select required value={target} onChange={(e) => setTarget(e.target.value)}>
                        {targets(op).map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button disabled={busy || !operations.some((a) => a === op) || !validAction(op, target)}>
                      {t("Verify passkey and run")}
                    </button>
                  </form>
                ) : null}
                <button type="button" disabled={busy} onClick={() => void perform("revoke", node, "host")}>
                  {t("Revoke node access")}
                </button>
                <ul>
                  {board.data.actions
                    .filter((a) => a.node_id === node)
                    .map((a) => (
                      <li key={a.id}>
                        {t(a.operation)} · {t(a.status)}
                        {a.result && <pre>{a.result}</pre>}
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </>
        )}
        {message && <p role="status">{t(message)}</p>}
      </section>
    </>
  );
}
