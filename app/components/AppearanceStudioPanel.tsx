import type { CSSProperties } from "react";
import {
  appearanceTokens,
  type AppearanceStudioConfig,
  type Mode,
  type ShortcutPlacement,
} from "../lib/erp-appearance";

const displayPresets = [
  [90, "Compact"],
  [100, "Standard"],
  [110, "Large"],
] as const;

const visiblePlacements = [
  ["pin_top_header", "Top header"],
  ["pin_dashboard_top_bar", "Dashboard quick actions"],
] as const satisfies readonly (readonly [ShortcutPlacement, string])[];

type Props = {
  config: AppearanceStudioConfig;
  mode: Mode;
  onChange: (config: AppearanceStudioConfig) => void;
  t: (text: string) => string;
};

export function AppearanceStudioPanel({ config, mode, onChange, t }: Props) {
  const update = <K extends keyof AppearanceStudioConfig,>(key: K, value: AppearanceStudioConfig[K]) =>
    onChange({ ...config, [key]: value });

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
          {!displayPresets.some(([value]) => value === config.fontScale) && (
            <p>{t("Saved custom size")}: {config.fontScale}%</p>
          )}
          <label>{t("Font weight")}
            <select value={config.fontWeight}
              onChange={e => update("fontWeight", Number(e.currentTarget.value) as AppearanceStudioConfig["fontWeight"])}>
              {config.fontWeight !== 400 && config.fontWeight !== 700 && (
                <option value={config.fontWeight} disabled>{t("Saved custom weight")} ({config.fontWeight})</option>
              )}
              <option value={400}>{t("Normal")}</option>
              <option value={700}>{t("Bold")}</option>
            </select>
          </label>
        </fieldset>
        <fieldset>
          <legend>{t("Brand color")}</legend>
          <div className="appearance-studio-theme">
            <label>{t("Primary color")}
              <input type="color" value={config.primary} onChange={e => update("primary", e.currentTarget.value)}/>
              <span>{config.primary.toUpperCase()}</span>
            </label>
          </div>
        </fieldset>
        <fieldset className="appearance-studio-placements">
          <legend>{t("Shortcut placement")}</legend>
          <p>{t("This studio is always available from Settings. Optional shortcuts appear only where enabled.")}</p>
          {visiblePlacements.map(([key, label]) => (
            <label key={key}>
              <input type="checkbox" checked={config.button_placements_json[key]}
                onChange={e => update("button_placements_json", {
                  ...config.button_placements_json, [key]: e.currentTarget.checked,
                })}/>
              {t(label)}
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

