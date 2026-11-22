import { useEffect, useRef, useState } from "react";
import {
  appearanceTarget,
  emptyAppearance,
  groups,
  themeCss,
  validAppearance,
  type Appearance,
  type Colors,
  type Mode,
} from "../lib/erp-appearance";
type Props = {
  saved: Appearance | null;
  mode: Mode;
  path: string;
  canEdit: boolean;
  t: (key: string) => string;
};
export function ErpAppearance({ saved, mode, path, canEdit, t }: Props) {
  const initial = saved || emptyAppearance;
  const [current, setCurrent] = useState(initial),
    [draft, setDraft] = useState<Appearance | null>(null),
    [key, setKey] = useState("menu"),
    [picked, setPicked] = useState(""),
    [picking, setPicking] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [locations,setLocations]=useState<Record<string,string>>({});
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    setCurrent(saved || emptyAppearance);
  }, [saved]);
  const applied = draft || current;
  const hasItems = Object.keys(applied.light)
    .concat(Object.keys(applied.dark))
    .some((k) => k.startsWith("field:") || k.startsWith("item:"));
  useEffect(() => {
    if (!hasItems && !picking) return;
    const shell = document.querySelector(".j-shell");
    if (!shell) return;
    function mark(node: Element) {
      for (const el of [
        node,
        ...node.querySelectorAll(
          "input,select,textarea,a,summary,button,[role=tab]",
        ),
      ]) {
        if (!el.matches("input,select,textarea,a,summary,button,[role=tab]"))
          continue;
        const target = appearanceTarget(el, path);
        if (target) el.setAttribute("data-erp-style", target.key);
      }
    }
    mark(shell);
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const n of change.addedNodes) if (n instanceof Element) mark(n);
      }
    });
    observer.observe(shell, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [path, hasItems, picking]);
  useEffect(() => {
    if (!picking) return;
    function finish() {
      setPicking(false);
      dialog.current?.showModal();
    }
    function select(e: MouseEvent) {
      if (
        !(e.target instanceof Element) ||
        e.target.closest("[data-appearance-editor]")
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const target = appearanceTarget(e.target, path);
      if (!target) return;
      setKey(target.key);
      setPicked(target.name);
      finish();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") finish();
    }
    document.addEventListener("click", select, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("click", select, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [picking, path]);
  function changeMode(next: Mode) {
    try {
      localStorage.setItem("jupiter-dashboard-theme", next);
    } catch {}
    window.dispatchEvent(new Event("jupiter-theme-change"));
  }
  function open() {
    const places:Record<string,string>={};
    document.querySelectorAll<HTMLElement>("button[data-help-location]").forEach(el=>{
      const k=el.dataset.helpLocation;
      if(k)places[k]=el.getAttribute("aria-label")||k;
    });
    for(const k of current.hiddenHelp||[])if(!places[k])places[k]=k;
    setLocations(places);
    setDraft(current);
    setKey("menu");
    setError("");
    dialog.current?.showModal();
  }
  function close() {
    dialog.current?.close();
    setDraft(null);
    setPicking(false);
  }
  function setColors(next: Colors) {
    if (!draft) return;
    const colors = { ...draft[mode] };
    if (Object.values(next).some(Boolean))
      colors[key] = Object.fromEntries(
        Object.entries(next).filter(([, v]) => v),
      );
    else delete colors[key];
    setDraft({ ...draft, [mode]: colors });
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/erp-appearance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const data = await res.json() as {appearance?:unknown;error?:string};
      if (!res.ok || !validAppearance(data.appearance))
        throw Error(data.error || "Could not save settings.");
      setCurrent(data.appearance);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save settings.");
    } finally {
      setBusy(false);
    }
  }
  const values = draft?.[mode][key] || {},
    defaults =
      mode === "dark"
        ? { background: "#18253a", text: "#e8eef7", border: "#445570" }
        : { background: "#ffffff", text: "#22354d", border: "#c2cfde" };
  return (
    <>
      <style>{themeCss(applied)}</style>
      <div className="erp-theme-tools" data-appearance-editor="">
        <button
          type="button"
          aria-label={t(
            mode === "dark" ? "Switch to Normal mode" : "Switch to Dark mode",
          )}
          title={t(
            mode === "dark" ? "Switch to Normal mode" : "Switch to Dark mode",
          )}
          onClick={() => changeMode(mode === "dark" ? "light" : "dark")}
        >
          {mode === "dark" ? "☀" : "☾"}
        </button>
        {canEdit && (
          <button
            type="button"
            aria-label={t("Menu and field colors")}
            title={t("Menu and field colors")}
            onClick={open}
          >
            ◐
          </button>
        )}
      </div>
      {picking && (
        <div data-appearance-editor="" className="appearance-pick-note">
          {t("Select a menu item or a form field.")}{" "}
          <button
            onClick={() => {
              setPicking(false);
              dialog.current?.showModal();
            }}
          >
            {t("Cancel")}
          </button>
        </div>
      )}
      {canEdit && (
        <dialog
          data-appearance-editor=""
          className="appearance-dialog"
          ref={dialog}
          aria-label={t("Menu and field colors")}
          onCancel={(e) => {
            e.preventDefault();
            close();
          }}
        >
          <h2>{t("Menu and field colors")}</h2>
          <fieldset disabled={busy}>
            <label>
              {t("Mode")}
              <select
                value={mode}
                onChange={(e) => changeMode(e.target.value as Mode)}
              >
                <option value="light">{t("Normal")}</option>
                <option value="dark">{t("Dark")}</option>
              </select>
            </label>
            <label>
              {t("Apply colors to")}
              <select
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  setPicked("");
                }}
              >
                {Object.entries(groups).map(([k, v]) => (
                  <option key={k} value={k}>
                    {t(v)}
                  </option>
                ))}
                {Array.from(new Set([key, ...Object.keys(draft?.[mode] || {})]))
                  .filter((k) => !Object.hasOwn(groups, k))
                  .map((k) => (
                    <option key={k} value={k}>
                      {k === key && picked
                        ? picked
                        : k
                            .split("#")
                            .at(-1)!
                            .replace(/^(item|field):/, "")
                            .slice(0, 65)}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                dialog.current?.close();
                setPicking(true);
              }}
            >
              {t("Pick a menu or field on this page")}
            </button>
            <div className="appearance-colors">
              {(["background", "text", "border"] as const).map((prop, i) => (
                <div key={prop}>
                  <label>
                    {t(["Background color", "Text color", "Border color"][i])}
                    <input
                      type="color"
                      value={values[prop] || defaults[prop]}
                      onInput={e=>setColors({...values,[prop]:e.currentTarget.value})}
                      onChange={(e) =>
                        setColors({ ...values, [prop]: e.target.value })
                      }
                    />
                  </label>
                  <input aria-label={t(["Background color","Text color","Border color"][i])+" HEX"} className="appearance-hex" type="text" maxLength={7}
                    key={key+mode+(values[prop]||defaults[prop])}
                    defaultValue={values[prop]||defaults[prop]}
                    onChange={e=>{const v=e.currentTarget.value;if(/^#[0-9a-f]{6}$/i.test(v))setColors({...values,[prop]:v});}}
                    onBlur={e=>{e.currentTarget.value=values[prop]||defaults[prop];}}/>
                  <button
                    type="button"
                    disabled={!values[prop]}
                    onClick={() => setColors({ ...values, [prop]: undefined })}
                  >
                    {t("Reset")}
                  </button>
                </div>
              ))}
            </div>
            <details className="appearance-help-locations"><summary>{t("Help button locations")}</summary>
              {Object.entries(locations).map(([k,label])=><label key={k}><input type="checkbox"
                checked={!draft?.hiddenHelp?.includes(k)} onChange={e=>{if(!draft)return;
                  const next=new Set(draft.hiddenHelp||[]);
                  if(e.target.checked)next.delete(k);else next.add(k);
                  setDraft({...draft,hiddenHelp:[...next]});}}/>{label}</label>)}</details>
            <output
              style={{
                backgroundColor: values.background || defaults.background,
                color: values.text || defaults.text,
                borderColor: values.border || defaults.border,
              }}
            >
              {picked || t(groups[key as keyof typeof groups] || "Preview")}
            </output>
          </fieldset>
          {error && <p role="alert">{t(error)}</p>}
          <footer>
            <button disabled={busy} onClick={close}>
              {t("Cancel")}
            </button>
            <button disabled={busy} onClick={save}>
              {t("Save settings")}
            </button>
          </footer>
        </dialog>
      )}
    </>
  );
}
