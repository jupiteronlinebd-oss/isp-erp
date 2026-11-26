// Presentation-only wording for system-generated network notices.
// Keep internal API identifiers, host setup, and audit data unchanged.
export function collectorDisplayText(value: string | null | undefined, context: "router" | "collector" | "receiver" = "collector"): string {
  const text = value ?? "";
  const name = context === "router" ? "API Bridge" : context === "receiver" ? "Remote Receiver" : "Network Collector";
  return text.replace(/\bOracle Collector\b/gi, name)
    .replace(/\bOracle receiver\b/gi, context === "receiver" ? "Remote Receiver" : name + " receiver")
    .replace(/\bOracle-only\b/gi, "collector-only")
    .replace(/\bOracle\b/gi, name)
    .replace(/ওরাকল|অরাকল/g, context === "router" ? "API ব্রিজ" : context === "receiver" ? "রিমোট রিসিভার" : "নেটওয়ার্ক কালেক্টর");
}
