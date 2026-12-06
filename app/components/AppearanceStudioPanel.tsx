import type { CSSProperties } from "react";
import "./customer-connection-control.css";
import {
  appearanceTokens,
  connectionButtonTokens,
  DEFAULT_CONNECTION_BUTTON_DESIGN,
  type ConnectionButtonDesign,
  SHORTCUT_PLACEMENTS,
  type AppearanceStudioConfig,
  type Mode,
  type ShortcutPlacement,
} from "../lib/erp-appearance";

const displayPresets = [
  [90, "Compact"],
  [100, "Default"],
  [110, "Large"],
  [120, "Extra Large"],
] as const;

const placementLabels: Record<ShortcutPlacement, string> = {
  pin_top_header: "Top header",
  pin_left_sidebar: "Left sidebar",
  pin_dashboard_top_bar: "Dashboard quick actions",
  pin_dashboard_widget: "Dashboard widget",
  pin_floating_drawer: "Floating shortcut",
};

type Props = {
  config: AppearanceStudioConfig;
  mode: Mode;
  onChange: (config: AppearanceStudioConfig) => void;
  t: (text: string) => string;
};

export function AppearanceStudioPanel({ config, mode, onChange, t }: Props) {
  const update = <K extends keyof AppearanceStudioConfig,>(key: K, value: AppearanceStudioConfig[K]) =>
    onChange({ ...config, [key]: value });
  const connectionButton = config.connectionButton ?? DEFAULT_CONNECTION_BUTTON_DESIGN;
  const updateConnection = <K extends keyof ConnectionButtonDesign,>(key: K, value: ConnectionButtonDesign[K]) =>
    update("connectionButton", { ...connectionButton, [key]: value });

  return (
    <div className="appearance-studio-grid">
      <div className="appearance-studio-controls">
        <fieldset>
          <legend>{t("Typography & display")}</legend>
          <div className="appearance-studio-presets" role="group" aria-label={t("Display size presets")}>
            {displayPresets.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={config.fontScale === value}
                onClick={() => update("fontScale", value)}>
                {t(label)} ({value}%)
              </button>
            ))}
          </div>
          <label>{t("Fine-tune display size")} <output>{config.fontScale}%</output>
            <input type="range" min={85} max={125} step={1} value={config.fontScale}
              onChange={e => update("fontScale", Number(e.currentTarget.value))}/>
          </label>
          <label>{t("Font weight")}
            <select value={config.fontWeight}
              onChange={e => update("fontWeight", Number(e.currentTarget.value) as AppearanceStudioConfig["fontWeight"])}>
              {[ [400, "Regular"], [500, "Medium"], [600, "Semi-Bold"], [700, "Bold"] ].map(([value, label]) =>
                <option key={value} value={value}>{t(String(label))} ({value})</option>
              )}
            </select>
          </label>
          <label>{t("Font style")}
            <select value={config.fontStyle}
              onChange={e => update("fontStyle", e.currentTarget.value as AppearanceStudioConfig["fontStyle"])}>
              <option value="modern">{t("Modern SaaS")} (Plus Jakarta Sans + Hind Siliguri)</option>
              <option value="corporate">{t("Clean Corporate")} (Inter + Noto Sans Bengali)</option>
              <option value="system">{t("System fonts")}</option>
            </select>
          </label>
        </fieldset>
        <fieldset>
          <legend>{t("Colors & surface")}</legend>
          <div className="appearance-studio-theme">
            {([["primary", "Primary color"], ["accent", "Accent color"], ["text", "Text color"]] as const)
              .map(([key, label]) => (
                <label key={key}>{t(label)}
                  <input type="color" value={config[key]} onChange={e => update(key, e.currentTarget.value)}/>
                  <span>{config[key].toUpperCase()}</span>
                </label>
              ))}
          </div>
          <label>{t("Sidebar theme")}
            <select value={config.sidebarTheme}
              onChange={e => update("sidebarTheme", e.currentTarget.value as AppearanceStudioConfig["sidebarTheme"])}>
              <option value="light">{t("Light White")}</option>
              <option value="dark">{t("Dark Slate")}</option>
            </select>
          </label>
          <label>{t("Button style")}
            <select value={config.buttonStyle}
              onChange={e => update("buttonStyle", e.currentTarget.value as AppearanceStudioConfig["buttonStyle"])}>
              <option value="flat">{t("Modern Flat")}</option>
              <option value="tactile">{t("3D Tactile")}</option>
            </select>
          </label>
          <label>{t("Table density")}
            <select value={config.tableDensity}
              onChange={e => update("tableDensity", e.currentTarget.value as AppearanceStudioConfig["tableDensity"])}>
              <option value="compact">{t("Compact")}</option>
              <option value="comfortable">{t("Comfortable")}</option>
            </select>
          </label>
        </fieldset>
        <fieldset>
          <legend>{t("Internet ON/OFF button")}</legend>
          <label>{t("Button size")}
            <select value={connectionButton.size} onChange={e => updateConnection("size", e.currentTarget.value as ConnectionButtonDesign["size"])}>
              <option value="compact">{t("Compact")} (44 × 20)</option>
              <option value="standard">{t("Standard")} (56 × 26)</option>
              <option value="large">{t("Large")} (70 × 32)</option>
            </select>
          </label>
          <label>{t("Button design")}
            <select value={connectionButton.style} onChange={e => updateConnection("style", e.currentTarget.value as ConnectionButtonDesign["style"])}>
              <option value="rounded">{t("Rounded")}</option>
              <option value="square">{t("Square")}</option>
              <option value="tactile">{t("3D Tactile")}</option>
            </select>
          </label>
          <div className="appearance-studio-theme">
            {([["onColor", "ON color"], ["offColor", "OFF color"]] as const).map(([key, label]) =>
              <label key={key}>{t(label)}<input type="color" value={connectionButton[key]} onChange={e => updateConnection(key, e.currentTarget.value)}/>
                <span>{connectionButton[key].toUpperCase()}</span></label>)}
          </div>
          <div aria-label={t("ON/OFF appearance preview (no router command)")} style={{...connectionButtonTokens(connectionButton), display:"flex", gap:12, flexWrap:"wrap", alignItems:"center"} as CSSProperties}>
            {(["on", "off"] as const).map(state =>
              <span key={state} className="connection-list-control" aria-hidden="true">
                <span className="connection-pill" data-connection-state={state} data-desired-state={state} style={{cursor:"default"}}>
                  <span className="connection-pill-label">{state.toUpperCase()}</span><span className="connection-pill-knob"/>
                </span>
              </span>)}
          </div>
          <button type="button" onClick={() => update("connectionButton", {...DEFAULT_CONNECTION_BUTTON_DESIGN})}>{t("Reset ON/OFF design")}</button>
        </fieldset>
        <fieldset className="appearance-studio-placements">
          <legend>{t("Shortcut placement")}</legend>
          <p>{t("This studio is always available from Settings. Optional shortcuts appear only where enabled.")}</p>
          {SHORTCUT_PLACEMENTS.map(key => (
            <label key={key}>
              <input type="checkbox" checked={config.button_placements_json[key]}
                onChange={e => update("button_placements_json", {
                  ...config.button_placements_json, [key]: e.currentTarget.checked,
                })}/>
              {t(placementLabels[key])}
            </label>
          ))}
        </fieldset>
      </div>
      <aside className="appearance-studio-preview" aria-label={t("Live preview")}
        style={appearanceTokens(config, mode) as CSSProperties}
        data-button-style={config.buttonStyle} data-table-density={config.tableDensity}
        data-sidebar-theme={config.sidebarTheme}>
        <h3>{t("Live preview")}</h3>
        <div className="appearance-studio-sample">
          <div className="appearance-studio-sample-sidebar">{t("Navigation")}</div>
          <div className="appearance-studio-sample-main">
            <h4>{t("Account overview")}</h4>
            <p>{t("Sample data only")}</p>
            <table aria-label={t("Sample table")}>
              <thead><tr><th scope="col">{t("Client")}</th><th scope="col">{t("Status")}</th></tr></thead>
              <tbody><tr><td>{t("Sample account")}</td><td><span className="appearance-studio-sample-badge">{t("Active")}</span></td></tr></tbody>
            </table>
            <span className="appearance-studio-sample-action">{t("Example action")}</span>
          </div>
        </div>
        <p>{t("Changes are temporary until you save.")}</p>
      </aside>
    </div>
  );
}
