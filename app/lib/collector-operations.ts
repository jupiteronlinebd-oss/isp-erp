export const nodeServices = [
  "collector",
  "chr",
  "messaging-bridge",
  "github-runner",
  "payment-relay",
  "billing-landing",
] as const;
export const nodeServiceLabels: Record<(typeof nodeServices)[number], string> =
  {
    collector: "Ubuntu collector service",
    chr: "MikroTik CHR",
    "messaging-bridge": "WhatsApp / SMS bridge",
    "github-runner": "GitHub Actions runner",
    "payment-relay": "Fixed-IP payment relay",
    "billing-landing": "Bill Due HTTP landing listener",
  };
export const instanceProfiles = ["radius", "syslog", "messaging"] as const;
export const hostOperations = [
  "start",
  "stop",
  "restart",
  "ping",
  "traceroute",
  "port-check",
  "deploy-now",
  "instance-create",
  "instance-start",
  "instance-stop",
  "instance-remove",
  "vault-sync",
  "vault-restore-drill",
  "rotate-logs",
  "clean-cache",
] as const;
export type HostOperation = (typeof hostOperations)[number];
export const hostCapabilities = [
  ...hostOperations,
  "inspector-snmp-read",
] as const;
export function validAction(op: string, target: string): boolean {
  if (["start", "stop", "restart"].includes(op))
    return nodeServices.some((s) => s === target);
  if (["ping", "traceroute", "port-check"].includes(op))
    return /^[1-9]\d{0,9}$/.test(target);
  if (op === "deploy-now") return target === "host";
  if (op.startsWith("instance-"))
    return (
      hostOperations.some((s) => s === op) &&
      instanceProfiles.some((s) => s === target)
    );
  return (
    [
      "vault-sync",
      "vault-restore-drill",
      "rotate-logs",
      "clean-cache",
    ].includes(op) && target === "host"
  );
}

export type HostServiceState =
  "active" | "inactive" | "failed" | "unknown" | "not-installed";
export type RunnerJob = {
  id: number;
  run_id: number;
  workflow: string;
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  steps: {
    number: number;
    name: string;
    status: string;
    conclusion: string | null;
  }[];
};
export type HostOperationsStatus = {
  observed_at_ms: number;
  services: {
    target: (typeof nodeServices)[number];
    state: HostServiceState;
  }[];
  runner: {
    configured: boolean;
    source: "github";
    status: "online" | "offline" | "unknown";
    busy: boolean | null;
    repository?: string;
    name?: string;
    unit_state: HostServiceState;
    checked_at_ms: number | null;
    jobs: RunnerJob[];
    truncated: boolean;
    error?: string;
  };
  relay: {
    configured: boolean;
    fixed_ip_required: boolean;
    state: HostServiceState;
    ready: false;
    reason:
      | "not_configured"
      | "fixed_ip_not_required"
      | "merchant_verification_required";
  };
};
const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
const serviceState = (v: unknown): HostServiceState =>
  ["active", "inactive", "failed", "unknown", "not-installed"].includes(
    String(v),
  )
    ? (v as HostServiceState)
    : "unknown";
const positiveId = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const fresh = (v: unknown, now: number): v is number =>
  positiveId(v) && v <= now + 30000 && v >= now - 180000;
const jobStatus = (v: unknown) =>
  typeof v === "string" &&
  [
    "queued",
    "in_progress",
    "completed",
    "waiting",
    "pending",
    "requested",
  ].includes(v)
    ? v
    : "unknown";
const conclusion = (v: unknown) =>
  typeof v === "string" &&
  [
    "success",
    "failure",
    "neutral",
    "cancelled",
    "skipped",
    "timed_out",
    "action_required",
    "stale",
    "startup_failure",
  ].includes(v)
    ? v
    : null;
const instant = (v: unknown) =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(v) &&
  v.length <= 32 &&
  Number.isFinite(Date.parse(v))
    ? v
    : null;
// Metadata only. Never accept journal output, environment, URLs or credential fields.
const label = (v: unknown, max = 80) =>
  typeof v === "string"
    ? v
        .replace(/\b(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]+/gi, "[redacted]")
        .replace(
          /\b(?:bearer\s+\S+|(?:authorization|token|password|secret|api[_ -]?key)\s*[:=]\s*[^\r\n]+)/gi,
          "[redacted]",
        )
        .replace(/https?:\/\/\S+/gi, "[link omitted]")
        .replace(/[\x00-\x1f\x7f]/g, " ")
        .slice(0, max)
    : "";

/** Validate authenticated host observations again at the ERP boundary. A running
 * systemd unit is not proof of a connected or idle GitHub runner. Missing and
 * stale evidence cannot enable controls, or become a synthetic successful job.
 */
export function readHostOperations(
  value: unknown,
  now = Date.now(),
): HostOperationsStatus | null {
  const row = record(value);
  if (!row || !fresh(row.observed_at_ms, now)) return null;
  const runner = record(row.runner) ?? {},
    relay = record(row.relay) ?? {};
  const checked = fresh(runner.checked_at_ms, now)
    ? runner.checked_at_ms
    : null;
  const configured = runner.configured === true && runner.source === "github";
  const status =
    configured &&
    checked !== null &&
    ["online", "offline"].includes(String(runner.status))
      ? (runner.status as "online" | "offline")
      : "unknown";
  const jobs: RunnerJob[] = [];
  if (configured && checked !== null && Array.isArray(runner.jobs)) {
    for (const value of runner.jobs.slice(0, 3)) {
      const job = record(value);
      if (
        !job ||
        !positiveId(job.id) ||
        !positiveId(job.run_id) ||
        typeof job.head_sha !== "string" ||
        !/^[a-f0-9]{40}$/.test(job.head_sha)
      )
        continue;
      const steps: RunnerJob["steps"] = [];
      for (const value of Array.isArray(job.steps)
        ? job.steps.slice(0, 4)
        : []) {
        const step = record(value);
        if (step && positiveId(step.number))
          steps.push({
            number: step.number,
            name: label(step.name),
            status: jobStatus(step.status),
            conclusion: conclusion(step.conclusion),
          });
      }
      jobs.push({
        id: job.id,
        run_id: job.run_id,
        workflow: label(job.workflow),
        name: label(job.name),
        head_sha: job.head_sha,
        status: jobStatus(job.status),
        conclusion: conclusion(job.conclusion),
        started_at: instant(job.started_at),
        completed_at: instant(job.completed_at),
        steps,
      });
    }
  }
  const services: HostOperationsStatus["services"] = [];
  for (const value of Array.isArray(row.services)
    ? row.services.slice(0, nodeServices.length)
    : []) {
    const item = record(value);
    if (
      item &&
      nodeServices.some((s) => s === item.target) &&
      !services.some((s) => s.target === item.target)
    )
      services.push({
        target: item.target as (typeof nodeServices)[number],
        state: serviceState(item.state),
      });
  }
  const errors = [
    "not_configured",
    "credentials_unavailable",
    "api_unavailable",
    "identity_mismatch",
  ];
  return {
    observed_at_ms: row.observed_at_ms,
    services,
    runner: {
      configured,
      source: "github",
      status,
      busy:
        status !== "unknown" && typeof runner.busy === "boolean"
          ? runner.busy
          : null,
      ...(typeof runner.repository === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(
        runner.repository,
      )
        ? { repository: runner.repository }
        : {}),
      ...(typeof runner.name === "string" ? { name: label(runner.name) } : {}),
      unit_state: serviceState(runner.unit_state),
      checked_at_ms: checked,
      jobs,
      truncated: runner.truncated === true,
      ...(typeof runner.error === "string" && errors.includes(runner.error)
        ? { error: runner.error }
        : {}),
    },
    relay: {
      configured: relay.configured === true,
      fixed_ip_required: relay.fixed_ip_required === true,
      state: serviceState(relay.state),
      ready: false,
      reason:
        relay.configured !== true
          ? "not_configured"
          : relay.fixed_ip_required !== true
            ? "fixed_ip_not_required"
            : "merchant_verification_required",
    },
  };
}

export function hostServiceActionError(
  target: string,
  operation: string,
  value: unknown,
  now = Date.now(),
): string | null {
  if (
    !["start", "stop", "restart"].includes(operation) ||
    !["github-runner", "payment-relay"].includes(target)
  )
    return null;
  const status = readHostOperations(value, now);
  if (!status) return "Fresh host operation evidence is required";
  if (target === "payment-relay") {
    if (
      !status.relay.configured ||
      !status.relay.fixed_ip_required ||
      ["unknown", "not-installed"].includes(status.relay.state)
    )
      return "A configured fixed-IP payment relay is required";
    return null;
  }
  const runner = status.runner;
  if (
    !runner.configured ||
    ["unknown", "not-installed"].includes(runner.unit_state)
  )
    return "Runner service identity is not verified";
  if (
    runner.busy !== false ||
    runner.checked_at_ms === null ||
    runner.status === "unknown"
  )
    return "Runner must have a fresh verified idle state";
  if (
    operation === "start" &&
    ["inactive", "failed"].includes(runner.unit_state)
  )
    return null;
  if (runner.status !== "online")
    return "Runner must have a fresh verified idle state";
  return null;
}
