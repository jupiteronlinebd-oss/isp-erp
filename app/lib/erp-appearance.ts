export type Mode = "light" | "dark";
export type Colors = { background?: string; text?: string; border?: string };
export type Palette = Record<string, Colors>;
export type Appearance = { revision: string; light: Palette; dark: Palette; hiddenHelp?:string[] };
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
