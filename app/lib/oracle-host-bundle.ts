import inspectorSource from "../../scripts/mikrotik/oracle-inspector-snmp.py?raw";
import controllerSource from "../../scripts/mikrotik/oracle-host-controller.py?raw";
import healthSource from "../../scripts/mikrotik/oracle-host-health.py?raw";
import probeSource from "../../scripts/mikrotik/oracle-api-ssl-probe.py?raw";

export type OracleHostBundle = {
  schema: 1;
  version: string;
  capabilities: string[];
  files: Array<{ name: string; sha256: string; content: string }>;
};

async function sha256(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

let approvedBundle: Promise<OracleHostBundle> | undefined;

/** Fixed shipped sources only. Device data never selects code, names or URLs. */
export function getOracleHostBundle(): Promise<OracleHostBundle> {
  return approvedBundle ??= (async () => {
    const sources = [
      { name: "oracle-api-ssl-probe.py", content: probeSource },
      { name: "oracle-host-controller.py", content: controllerSource },
      { name: "oracle-host-health.py", content: healthSource },
      { name: "oracle-inspector-snmp.py", content: inspectorSource },
    ];
    const files = await Promise.all(sources.map(async (file) => ({ ...file, sha256: await sha256(file.content) })));
    const version = await sha256(files.map((file) => `${file.name}:${file.sha256}\n`).join(""));
    return { schema: 1, version, capabilities: ["router-api-test","inspector-snmp-read"], files };
  })();
}
