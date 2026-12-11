export type MikrotikInstallPart = "both" | "pppoe" | "monitor" | "legacy";

/** A download/import wrapper only. The server reuses the reviewed installers. */
export function buildMikrotikFetchInstaller(
  routerId: number,
  token: string,
  origin: string,
  part: MikrotikInstallPart = "both",
  snmp = part === "both",
): string {
  if (!Number.isSafeInteger(routerId) || routerId < 1) throw Error("Invalid router ID.");
  if (!["both", "pppoe", "monitor", "legacy"].includes(part)) throw Error("Invalid installer selection.");
  if (!(part === "legacy" ? /^[a-f0-9]{64}$/i : /^josmt_[a-f0-9]{64}$/).test(token)) {
    throw Error("Use the credential issued for this installer.");
  }
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw Error("A valid HTTPS ERP origin is required.");
  }
  const endpoint = url.origin + "/api/mikrotik/install/" + routerId + "?part=" + part + "&snmp=" + Number(snmp);
  // A new filename per generated command cannot overwrite a customer's export.
  const file = "jupiter-setup-" + routerId + "-" + crypto.randomUUID().replaceAll("-", "").slice(0, 12) + ".rsc";
  const quote = (value: string) => JSON.stringify(value).replaceAll("$", "\\$");
  return [
    "{ :local f " + quote(file) + ";",
    ':if ([:len [/file find where name=$f]] > 0) do={ :error "Setup file already exists; generate a new command" };',
    ":do { /tool fetch url=" + quote(endpoint) + " http-method=get http-header-field=" + quote("Authorization: Bearer " + token) +
      " check-certificate=yes http-max-redirect-count=0 output=file dst-path=$f;",
    '/import file-name=$f; /file remove $f; :put "ERP installer applied; check device receipts in ERP";',
    '} on-error={ :do { :if ([:len [/file find where name=$f]]>0) do={ /file remove $f } } on-error={ :put ("Remove setup file manually: " . $f) }; :error "ERP install failed; review terminal output and device receipts" } }',
  ].join(" ");
}
