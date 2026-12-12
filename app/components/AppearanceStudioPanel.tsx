import type { CSSProperties } from "react";
import "./customer-connection-control.css";
import {
  appearanceTokens,
  connectionButtonTokens,
  connectionButtonDimensions,
  CONNECTION_BUTTON_LIMITS,
  lowConnectionContrast,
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

type ConnectionFieldsProps = {
  value: ConnectionButtonDesign;
  onChange: (value: ConnectionButtonDesign) => void;
  t: (text: string) => string;
  bn?: boolean;
  disabled?: boolean;
};

export function ConnectionButtonFields({ value, onChange, t, bn, disabled }: ConnectionFieldsProps) {
  const label = (en: string, bangla: string) => bn ? bangla : t(en);
  const dims = connectionButtonDimensions(value);
  const tokens = connectionButtonTokens(value);
  const { width, height, circleSize, fontSize, ...preset } = value;
  const custom = [width, height, circleSize, fontSize].some(n => n !== undefined);
  function resize(key: keyof typeof CONNECTION_BUTTON_LIMITS, n: number) {
    const next = { ...value, [key]: n };
    // Keep the knob and both labels inside the track as the user shrinks it.
    const { maxCircle } = connectionButtonDimensions(next);
    if (next.circleSize !== undefined && next.circleSize > maxCircle) next.circleSize = maxCircle;
    const { maxFont } = connectionButtonDimensions(next);
    if (next.fontSize !== undefined && next.fontSize > maxFont) next.fontSize = maxFont;
    onChange(next);
  }
  function chooseStyle(choice: string) {
    const { finish, ...previous } = value;
    if (choice === "glossy" || choice === "slim" || choice === "glass" || choice === "flat") {
      onChange({ ...previous, style: "rounded", finish: choice });
    } else if (choice === "rounded" || choice === "square" || choice === "tactile") {
      onChange({ ...previous, style: choice });
    }
  }
  function autoText() {
    const { onTextColor, offTextColor, ...automatic } = value;
    onChange(automatic);
  }
  return (
    <fieldset className="connection-design-fields" disabled={disabled}>
      <legend>{label("Internet ON/OFF button", "ইন্টারনেট ON/OFF বাটন")}</legend>
      <div className="connection-design-presets">
        <label>{label("Button size", "বাটনের মাপ")}
          <select data-connection-field="size" value={custom ? "custom" : value.size}
            onChange={e => onChange({ ...preset, size: e.currentTarget.value as ConnectionButtonDesign["size"] })}>
            {custom && <option value="custom" disabled>{label("Custom", "নিজস্ব মাপ")}</option>}
            <option value="compact">{label("Compact", "ছোট")} (44 × 20)</option>
            <option value="standard">{label("Standard", "সাধারণ")} (56 × 26)</option>
            <option value="large">{label("Large", "বড়")} (70 × 32)</option>
          </select>
        </label>
        <label>{label("Button design", "বাটনের ধরন")}
          <select data-connection-field="style" value={value.finish ?? value.style}
            onChange={e => chooseStyle(e.currentTarget.value)}>
            <option value="glossy">{t("3D Glossy & Bevel (Default)")}</option>
            <option value="slim">{t("Modern Slim Pill")}</option>
            <option value="glass">{t("Soft Glass")}</option>
            <option value="flat">{t("Classic Flat")}</option>
            <option value="rounded">{label("Rounded", "গোলাকার")}</option>
            <option value="square">{label("Square", "চৌকো")}</option>
            <option value="tactile">{label("3D Tactile", "থ্রিডি")}</option>
          </select>
        </label>
      </div>
      <label className="connection-text-option">
        <input type="checkbox" role="switch" data-connection-field="showText" checked={value.showText !== false}
          onChange={e => onChange({ ...value, showText: e.currentTarget.checked })}/>
        {t("Show ON/OFF Text")}
      </label>
      <div className="connection-design-sizes">
        {([
          ["width", label("Width", "প্রস্থ"), CONNECTION_BUTTON_LIMITS.width[1]],
          ["height", label("Height", "উচ্চতা"), CONNECTION_BUTTON_LIMITS.height[1]],
          ["circleSize", label("Circle size", "বৃত্তের মাপ"), dims.maxCircle],
          ["fontSize", label("Font size", "লেখার মাপ"), dims.maxFont],
        ] as const).map(([key, name, max]) =>
          <label key={key}>{name} <output>{dims[key]} px</output>
            <input key={max} type="range" data-connection-field={key} aria-label={name} aria-valuetext={dims[key] + " px"}
              min={CONNECTION_BUTTON_LIMITS[key][0]} max={max} step={1} value={dims[key]}
              onChange={e => resize(key, e.currentTarget.valueAsNumber)}/>
          </label>)}
      </div>
      <small>{label("Widen the button for larger text. A larger circle also needs more height.",
        "বড় লেখার জন্য প্রস্থ বাড়ান। বৃত্ত বড় করতে উচ্চতাও বাড়ান।")}</small>
      <div className="appearance-studio-theme connection-design-colors">
        {([
          ["onColor", label("ON background", "ON পটভূমি"), value.onColor],
          ["onTextColor", label("ON text color", "ON লেখার রং"), tokens["--connection-switch-on-ink"]],
          ["offColor", label("OFF background", "OFF পটভূমি"), value.offColor],
          ["offTextColor", label("OFF text color", "OFF লেখার রং"), tokens["--connection-switch-off-ink"]],
        ] as const).map(([key, name, color]) =>
          <label key={key}>{name}
            <input data-connection-field={key} type="color" aria-label={name} value={color}
              onChange={e => onChange({ ...value, [key]: e.currentTarget.value })}/>
            <span>{color.toUpperCase()}</span>
          </label>)}
      </div>
      <div className="connection-design-preview" role="img" aria-label={label("ON/OFF preview", "ON/OFF নমুনা")}
        style={{ ...tokens, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" } as CSSProperties}>
        {(["on", "off"] as const).map(state =>
          <span key={state} className="connection-list-control" aria-hidden="true">
            <span className="connection-pill" data-connection-state={state} data-desired-state={state} style={{ cursor: "default" }}>
              <span className="connection-pill-label" style={{ whiteSpace: "nowrap" }}>{state.toUpperCase()}</span>
              <span className="connection-pill-knob"/>
            </span>
          </span>)}
      </div>
      {value.showText !== false && lowConnectionContrast(value) && <small role="status">{label("Low contrast. Try automatic text colors.", "লেখা অস্পষ্ট। স্বয়ংক্রিয় রং ব্যবহার করুন।")}</small>}
      <div className="connection-design-actions">
        <button type="button" onClick={autoText}>{label("Automatic text colors", "স্বয়ংক্রিয় লেখার রং")}</button>
        <button type="button" onClick={() => onChange({ ...DEFAULT_CONNECTION_BUTTON_DESIGN })}>{label("Reset ON/OFF design", "ON/OFF রিসেট")}</button>
      </div>
    </fieldset>
  );
}

export function AppearanceStudioPanel({ config, mode, onChange, t }: Props) {
  const update = <K extends keyof AppearanceStudioConfig,>(key: K, value: AppearanceStudioConfig[K]) =>
    onChange({ ...config, [key]: value });
  const connectionButton = config.connectionButton ?? DEFAULT_CONNECTION_BUTTON_DESIGN;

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
        <ConnectionButtonFields value={connectionButton} t={t} onChange={value => update("connectionButton", value)}/>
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
