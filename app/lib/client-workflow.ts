export const cores = [1, 2, 4, 6, 12, 24],
  ratios = [2, 4, 8, 16];
export const colors = [
  "Blue",
  "Orange",
  "Green",
  "Brown",
  "Slate",
  "White",
  "Red",
  "Black",
  "Yellow",
  "Violet",
  "Rose",
  "Aqua",
];
export const tags = [
  "client_code",
  "name",
  "mobile",
  "address",
  "zone",
  "package",
  "expiry_date",
  "billing_status",
] as const;
export const presetNames = [
  "code",
  "username",
  "password",
  "email",
  "status",
  "package",
  "zone",
] as const;
export type Presets = {
  revision: number;
  clean: boolean;
  enabled: Partial<Record<(typeof presetNames)[number], boolean>>;
  prefix: string;
  sequence: number;
  pattern: string;
  loginPrefix: string;
  rule: string;
  fixedSaved: boolean;
  email: string;
  status: string;
  package: string;
  zone: string;
  sync: boolean;
  template: string;
};
export const defaults: Presets = {
  revision: 0,
  clean: false,
  enabled: {},
  prefix: "",
  sequence: 1,
  pattern: "prefix",
  loginPrefix: "",
  rule: "random",
  fixedSaved: false,
  email: "",
  status: "",
  package: "",
  zone: "",
  sync: false,
  template: "{client_code} · {name}",
};
export function renderComment(template: string, data: Record<string, unknown>) {
  return template
    .replace(/\{([a-z_]+)\}/g, (_, tag) =>
      tags.includes(tag) ? String(data[tag] ?? "") : "",
    )
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim();
}
export function firstBill(
  start: string,
  day: number,
  rate: string,
  prorate: boolean,
) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(start) ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 31 ||
    !rate ||
    !Number.isFinite(+rate) ||
    +rate < 0
  )
    return null;
  const [y, m] = start.split("-").map(Number),
    joined = Date.parse(start + "T00:00:00Z");
  if (
    !Number.isFinite(joined) ||
    new Date(joined).toISOString().slice(0, 10) !== start
  )
    return null;
  const anchor = (month: number) =>
    Date.UTC(
      y,
      month,
      Math.min(day, new Date(Date.UTC(y, month + 1, 0)).getUTCDate()),
    );
  const i = joined < anchor(m - 1) ? m - 2 : m - 1,
    end = anchor(i + 1),
    days = (end - joined) / 86400000;
  const paisa = Math.round(+rate * 100);
  return {
    days,
    end: new Date(end).toISOString().slice(0, 10),
    amount:
      (prorate
        ? Math.round((paisa * days) / ((end - anchor(i)) / 86400000))
        : paisa) / 100,
  };
}
export type Trace = {
  source_label: string;
  upstream_cores: number | null;
  splitter_ratio: number | null;
  splitter_name: string;
  splitter_port: number | null;
  revision: number;
};
export type EntryTools = {
  trace: Trace | null;
  sources: string[];
  splitters: string[];
  day: number;
  individual: boolean;
  prorate: boolean;
  invoice: string | null;
};
export function readTrace(f: FormData): Trace {
  const read = (key: string) => String(f.get(key) ?? "").trim();
  const source_label = read("source_label"),
    splitter_name = read("splitter_name"),
    upstream_cores = read("upstream_cores")
      ? Number(read("upstream_cores"))
      : null,
    splitter_ratio = read("splitter_ratio")
      ? Number(read("splitter_ratio"))
      : null,
    splitter_port = read("splitter_port")
      ? Number(read("splitter_port"))
      : null,
    revision = Number(read("trace_revision"));
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    source_label.length > 180 ||
    splitter_name.length > 100 ||
    /[\x00-\x1f]/.test(source_label + splitter_name) ||
    (upstream_cores !== null && !cores.includes(upstream_cores)) ||
    (splitter_ratio !== null && !ratios.includes(splitter_ratio)) ||
    (splitter_port !== null &&
      (!Number.isInteger(splitter_port) ||
        !splitter_name ||
        !splitter_ratio ||
        splitter_port < 1 ||
        splitter_port > splitter_ratio))
  )
    throw Error(
      "Invalid fiber details. Choose a splitter, ratio and a port within its range.",
    );
  return {
    source_label,
    splitter_name,
    upstream_cores,
    splitter_ratio,
    splitter_port,
    revision,
  };
}
