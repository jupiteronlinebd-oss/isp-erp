import { useState, type FormEvent } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

const endpoint = "/api/collector/hosts?retention=receiver";
type Policy = { retention_days: number; max_mib: number; reserve_mib: number };
const fields = [
  ["retention_days", "Raw sample retention (days)", 1, 365],
  ["max_mib", "Telemetry storage limit (MiB)", 16, 120],
  ["reserve_mib", "Disk space reserve (MiB)", 64, 8192],
] as const;

export default function CollectorReceiverRetention() {
  const { t } = useUiLanguage();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function request(value?: Policy) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(endpoint, value ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
      } : undefined);
      if (!response.ok) throw Error("Receiver policy unavailable");
      const next = await response.json() as Policy;
      if (!next || !fields.every(([key]) => Number.isInteger(next[key]))) throw Error("Invalid receiver policy");
      setPolicy(next);
      if (value) setMessage("Receiver retention saved.");
    } catch {
      setMessage("Receiver retention policy is unavailable.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy && policy) void request(policy);
  }

  return <section className="cw-panel" data-section-key="collector-receiver-retention">
    <h3>{t("Receiver telemetry rotation")}</h3>
    <p>{t("Oldest raw samples expire first. Monthly DIS reports are preserved.")}</p>
    {policy ? <form className="cw-form" onSubmit={submit}>
      {fields.map(([key, label, min, max]) =>
        <label className="cw-field" key={key} data-field-key={"receiver-" + key}>{t(label)}
          <input type="number" required min={min} max={max} value={policy[key]}
            onChange={event => setPolicy({ ...policy, [key]: event.target.valueAsNumber || 0 })} />
        </label>
      )}
      <button className="cw-primary" disabled={busy}>{t("Save receiver policy")}</button>
    </form> : <button type="button" disabled={busy} onClick={() => void request()}>{t("Load receiver policy")}</button>}
    {message && <p role="status">{t(message)}</p>}
  </section>;
}
