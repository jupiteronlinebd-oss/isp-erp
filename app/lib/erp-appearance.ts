export type Mode = "light" | "dark";
export type Colors = { background?: string; text?: string; border?: string };
export type Palette = Record<string, Colors>;
export type Appearance = { revision: string; light: Palette; dark: Palette; hiddenHelp?:string[]; studio?: AppearanceStudioConfig };
export const SHORTCUT_PLACEMENTS = ["pin_top_header", "pin_left_sidebar", "pin_dashboard_top_bar", "pin_dashboard_widget", "pin_floating_drawer"] as const;
export type ShortcutPlacement = (typeof SHORTCUT_PLACEMENTS)[number];
export type AppearanceStudioConfig = {
  fontScale: number;
  fontWeight: 400 | 500 | 600 | 700;
  fontStyle: "modern" | "corporate" | "system";
  primary: string;
  accent: string;
  text: string;
  sidebarTheme: Mode;
  buttonStyle: "flat" | "tactile";
  tableDensity: "compact" | "comfortable";
  button_placements_json: Record<ShortcutPlacement, boolean>;
};
export const DEFAULT_APPEARANCE_CONFIG: AppearanceStudioConfig = {
  fontScale: 100, fontWeight: 400, fontStyle: "modern",
  primary: "#0088CC", accent: "#7A2382", text: "#1E293B",
  sidebarTheme: "light", buttonStyle: "flat", tableDensity: "comfortable",
  button_placements_json: {
    pin_top_header: false, pin_left_sidebar: false, pin_dashboard_top_bar: false,
    pin_dashboard_widget: false, pin_floating_drawer: false,
  },
};
export function validAppearanceStudio(input: unknown): input is AppearanceStudioConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const value = input as AppearanceStudioConfig;
  const placements = value.button_placements_json;
  return Number.isInteger(value.fontScale) && value.fontScale >= 85 && value.fontScale <= 125 &&
    [400, 500, 600, 700].includes(value.fontWeight) &&
    ["modern", "corporate", "system"].includes(value.fontStyle) &&
    [value.primary, value.accent, value.text].every(color => typeof color === "string" && /^#[\da-f]{6}$/i.test(color)) &&
    ["light", "dark"].includes(value.sidebarTheme) && ["flat", "tactile"].includes(value.buttonStyle) &&
    ["compact", "comfortable"].includes(value.tableDensity) &&
    !!placements && typeof placements === "object" && !Array.isArray(placements) &&
    Object.keys(placements).length === SHORTCUT_PLACEMENTS.length &&
    SHORTCUT_PLACEMENTS.every(key => Object.hasOwn(placements, key) && typeof placements[key] === "boolean") &&
    Object.keys(value).length === Object.keys(DEFAULT_APPEARANCE_CONFIG).length &&
    Object.keys(DEFAULT_APPEARANCE_CONFIG).every(key => Object.hasOwn(value, key));
}
const fontStacks: Record<AppearanceStudioConfig["fontStyle"], string> = {
  modern: '"Plus Jakarta Sans", "Hind Siliguri", system-ui, sans-serif',
  corporate: 'Inter, "Noto Sans Bengali", system-ui, sans-serif',
  system: 'system-ui, "Noto Sans Bengali", sans-serif',
};
function luminance(color: string) {
  const channels = (color.slice(1).match(/../g) ?? []).map(channel => {
    const n = Number.parseInt(channel, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function readableText(color: string, surfaces: string[], fallback: string) {
  const foreground = luminance(color);
  return surfaces.every(surface => {
    const background = luminance(surface);
    return (Math.max(foreground, background) + 0.05) /
      (Math.min(foreground, background) + 0.05) >= 4.5;
  }) ? color : fallback;
}

/** Generates CSS only from validated scalars and fixed tokens, never arbitrary CSS text. */
export function appearanceTokens(config: AppearanceStudioConfig, mode: Mode): Record<string, string> {
  const c = validAppearanceStudio(config) ? config : DEFAULT_APPEARANCE_CONFIG;
  const dark = mode === "dark";
  const appBg = dark ? "#0F172A" : "#F8FAFC";
  const surfaceBg = dark ? "#17243A" : "#FFFFFF";
  const darkSidebar = dark || c.sidebarTheme === "dark";
  const sidebarBg = darkSidebar ? "#0F172A" : "#FFFFFF";
  const fallback = dark ? "#E2E8F0" : DEFAULT_APPEARANCE_CONFIG.text;
  return {
    "--font-family-base": fontStacks[c.fontStyle],
    "--font-size-scale": String(c.fontScale / 100),
    "--font-weight-body": String(c.fontWeight),
    "--font-weight-heading": String(Math.max(600, c.fontWeight)),
    "--color-primary": c.primary,
    "--color-on-primary": luminance(c.primary) > 0.179 ? "#000000" : "#FFFFFF",
    "--color-accent": c.accent,
    "--color-text-main": readableText(c.text, [appBg, surfaceBg], fallback),
    "--bg-app": appBg,
    "--bg-surface": surfaceBg,
    "--bg-sidebar": sidebarBg,
    "--color-sidebar-text": readableText(c.text, [sidebarBg], darkSidebar ? "#E2E8F0" : DEFAULT_APPEARANCE_CONFIG.text),
    "--radius-card": "0.75rem",
    "--table-row-density": c.tableDensity === "compact" ? "0.375rem" : "0.625rem",
    "--button-shadow": c.buttonStyle === "tactile" ? "0 3px 0 color-mix(in srgb, var(--color-primary) 65%, #000)" : "none",
  };
}

export const emptyAppearance: Appearance = {
  revision: "",
  light: {},
  dark: {},
};
export const appearanceKey = "erp.interface.appearance";
export const groups = {
  menu: "Menus",
  dropdown: "Dropdown menus",
  fields: "Form fields",
  labels: "Field labels",
  panels: "Sections and cards",
  page: "Page background",
} as const;
export function validAppearance(input: unknown): input is Appearance {
  if (!input || typeof input !== "object") return false;
  const value = input as Appearance;
  if (typeof value.revision !== "string" || value.revision.length > 80)
    return false;
  if (value.studio !== undefined && !validAppearanceStudio(value.studio)) return false;
  if(value.hiddenHelp!==undefined && (!Array.isArray(value.hiddenHelp) || value.hiddenHelp.length>500 ||
    value.hiddenHelp.some(k=>typeof k!=="string" || !/^[\w%./:#-]{1,360}$/.test(k)))) return false;
  return (["light", "dark"] as const).every((mode) => {
    const items = value[mode];
    if (
      !items ||
      typeof items !== "object" ||
      Array.isArray(items) ||
      Object.keys(items).length > 500
    )
      return false;
    return Object.entries(items).every(
      ([target, colors]) =>
        (Object.hasOwn(groups, target) ||
          /^(field|item):[\w%./:#-]{1,360}$/.test(target)) &&
        colors &&
        typeof colors === "object" &&
        !Array.isArray(colors) &&
        Object.entries(colors).every(
          ([key, v]) =>
            ["background", "text", "border"].includes(key) &&
            typeof v === "string" &&
            /^#[a-f0-9]{6}$/i.test(v),
        ),
    );
  });
}
const selectors: Record<keyof typeof groups, string> = {
  menu: ".j-sidebar,.j-topbar,.j-sidebar :is(summary,a,button),.j-topbar :is(summary,a,button),.profile-detail nav button",
  dropdown:
    ".j-account-dropdown,.j-account-dropdown :is(a,button,strong,small),.j-header-preferences[data-open=true] .j-preferences-panel,.j-header-preferences[data-open=true] .j-preferences-panel :is(a,button,strong),.j-search-panel,.j-topbar details[open]>div:not(.j-account-identity) :is(a,button)",
  fields:
    "input:not([type=checkbox],[type=radio],[type=hidden],[type=color],[type=image],[type=submit]),select,textarea",
  labels: ".j-content label,.j-content legend,.j-content .jos-field-caption",
  panels:
    ".j-content :is(section,article,fieldset,dialog,.card,.panel,.stat,.bl-stat,.profile-summary,.profile-detail,.jbd-op-card,.jbd-kpi)",
  page: ".j-content,.j-content>main,.j-content>div>main",
};
export function themeCss(style: Appearance) {
  const declarations = (c: Colors) =>
    [
      c.background && "background:" + c.background + "!important",
      c.text && "color:" + c.text + "!important",
      c.border && "border-color:" + c.border + "!important",
    ]
      .filter(Boolean)
      .join(";");
  const css: string[] = (style.hiddenHelp||[]).map(k=>'[data-help-location="'+k+'"]{display:none!important}');
  for (const mode of ["light", "dark"] as const) {
    const root = '.j-shell[data-theme="' + mode + '"]:not(#erp-theme-priority)';
    const entries = Object.entries(style[mode]);
    for (const [key, c] of entries.sort(
      ([a], [b]) =>
        Number(!Object.hasOwn(groups, a)) - Number(!Object.hasOwn(groups, b)),
    )) {
      const selector = Object.hasOwn(groups, key)
        ? selectors[key as keyof typeof groups]
        : '[data-erp-style="' + key + '"]';
      const priority=Object.hasOwn(groups,key)?"":":not(#erp-item-priority)";
      css.push(root + priority + " :is(" + selector + "){" + declarations(c) + "}");
    }
  }
  return css.join("\n");
}
export function appearanceTarget(
  element: Element,
  path: string,
): { key: string; name: string } | null {
  const el = element.closest<HTMLElement>(
    "input,textarea,select,a,summary,button,[role=tab]",
  );
  if (!el || el.closest("[data-appearance-editor]")) return null;
  const field = el.matches("input,select,textarea");
  if (
    field &&
    el.matches('[type="hidden"]')
  )
    return null;
  const label =
    el.getAttribute("aria-label") ||
    el.querySelector(".j-nav-label")?.textContent ||
    el.textContent ||
    "";
  const keyPart = field
    ? el.getAttribute("name") || el.id || el.getAttribute("aria-label")
    : el.getAttribute("data-menu-key") ||
      el.getAttribute("href")?.split(/[?#]/)[0] ||
      el.id ||
      el.getAttribute("name") ||
      label;
  if (!keyPart) return null;
  const scope = field ? path.replace(/\/\d+(?=\/|$)/g, "/:id") + "#" : "";
  const token = encodeURIComponent(keyPart.trim())
    .replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16))
    .slice(0, 270);
  const key = (field ? "field:" : "item:") + scope + token;
  if (!/^(field|item):[\w%./:#-]{1,360}$/.test(key)) return null;
  const name = field
    ? el.closest("label")?.firstChild?.textContent || keyPart
    : label || keyPart;
  return { key, name: name.trim().slice(0, 80) };
}

