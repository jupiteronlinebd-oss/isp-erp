import type { HostOperationsStatus } from "../lib/collector-operations";
import { nodeServiceLabels } from "../lib/collector-operations";
import { useUiLanguage } from "../lib/use-ui-language";

const date = (value: number | string | null) =>
  value === null
    ? "—"
    : new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" });
const titles: Record<string, string> = {
  active: "Running",
  inactive: "Stopped",
  failed: "Failed",
  unknown: "Unknown",
  "not-installed": "Not installed",
  online: "Online",
  offline: "Offline",
  not_configured: "Not configured",
  credentials_unavailable: "Runner observer credential is unavailable",
  api_unavailable: "GitHub observation is unavailable",
  identity_mismatch: "Configured runner identity did not match GitHub",
  queued: "Queued",
  in_progress: "In progress",
  completed: "Completed",
  waiting: "Waiting",
  pending: "Pending",
  requested: "Requested",
  success: "Success",
  failure: "Failed",
  neutral: "Neutral",
  cancelled: "Cancelled",
  skipped: "Skipped",
  timed_out: "Timed out",
  action_required: "Action required",
  stale: "Stale",
  startup_failure: "Startup failed",
};
const title = (value: string) => titles[value] ?? "Unknown";

/** An authenticated host observation, not a claim that a service or release was installed. */
export default function CollectorOperationsStatus({
  operations,
  online,
}: {
  operations: HostOperationsStatus | null;
  online: boolean;
}) {
  const { t } = useUiLanguage();
  if (!online || !operations)
    return (
      <div data-section-key="collector-runner-relay">
        <h3>{t("Runner & payment relay")}</h3>
        <p className="cw-note">
          {t(
            "Current runner and relay observations are unavailable. Update the enrolled host and check its heartbeat.",
          )}
        </p>
      </div>
    );
  const { runner, relay } = operations;
  const activity =
    runner.status === "online"
      ? runner.busy === true
        ? "Busy"
        : runner.busy === false
          ? "Idle"
          : "Unknown"
      : title(runner.status);
  const relayNote =
    relay.reason === "fixed_ip_not_required"
      ? "Fixed IP is not required; use Cloudflare directly."
      : relay.reason === "not_configured"
        ? "No fixed-IP payment relay is configured on this host."
        : "Relay service status is separate from merchant verification and payment settlement.";
  return (
    <div data-section-key="collector-runner-relay" className="cw-operations">
      <div className="cw-panel-heading">
        <h3>{t("Runner & payment relay")}</h3>
        <small>
          {t("Observed")}: <time>{date(operations.observed_at_ms)}</time> ·
          UTC+6
        </small>
      </div>
      <dl className="cw-health" data-section-key="collector-runner-summary">
        <div>
          <dt>{t("GitHub runner")}</dt>
          <dd>{t(runner.configured ? activity : "Not configured")}</dd>
        </div>
        <div>
          <dt>{t("Runner service")}</dt>
          <dd>{t(title(runner.unit_state))}</dd>
        </div>
        <div>
          <dt>{t("Payment relay service")}</dt>
          <dd>{t(relay.configured ? title(relay.state) : "Not configured")}</dd>
        </div>
        <div>
          <dt>{t("Merchant readiness")}</dt>
          <dd>{t(relay.configured ? "Not verified" : "Not configured")}</dd>
        </div>
      </dl>
      {runner.configured && (
        <p className="cw-note">
          {runner.name}
          {runner.repository ? " · " + runner.repository : ""} ·{" "}
          {t("GitHub checked")}: <time>{date(runner.checked_at_ms)}</time>
        </p>
      )}
      {runner.error && (
        <p className="cw-note" data-section-key="collector-runner-unavailable">
          {t("Runner observation")}: {t(title(runner.error))}
        </p>
      )}
      <p className="cw-note" data-section-key="collector-relay-note">
        {t(relayNote)}
      </p>
      {operations.services.length > 0 && (
        <ul className="cw-service-readings" aria-label={t("Observed services")}>
          {operations.services.map((service) => (
            <li key={service.target}>
              <span>{t(nodeServiceLabels[service.target])}</span>
              <strong>{t(title(service.state))}</strong>
            </li>
          ))}
        </ul>
      )}
      <h3 className="cw-subheading">{t("Runner jobs & test steps")}</h3>
      <p className="cw-note">
        {t(
          "Recent jobs assigned to this runner. Open the job log for full GitHub details; secrets and command output are not copied into the ERP.",
        )}
      </p>
      {runner.jobs.length > 0 ? (
        <ol className="cw-runner-jobs">
          {runner.jobs.map((job) => (
            <li key={job.id} data-runner-job={job.id}>
              <header>
                <div>
                  <strong>
                    {job.workflow || t("Workflow")} · {job.name || t("Job")}
                  </strong>
                  <small>
                    <code>{job.head_sha.slice(0, 12)}</code> · {t("Run")} #
                    {job.run_id}
                  </small>
                </div>
                <span
                  className="cw-pill"
                  data-state={
                    job.conclusion === "success" ? "online" : "pending"
                  }
                >
                  {t(title(job.conclusion ?? job.status))}
                </span>
              </header>
              <p className="cw-note">
                {t("Started")}: <time>{date(job.started_at)}</time>
                {job.completed_at && (
                  <>
                    {" "}
                    · {t("Completed")}: <time>{date(job.completed_at)}</time>
                  </>
                )}
              </p>
              {job.steps.length > 0 && (
                <ol className="cw-runner-steps">
                  {job.steps.map((step) => (
                    <li key={step.number}>
                      <span>
                        {step.number}. {step.name || t("Step")}
                      </span>
                      <strong>
                        {t(title(step.conclusion ?? step.status))}
                      </strong>
                    </li>
                  ))}
                </ol>
              )}
              {runner.repository && (
                <a
                  href={
                    "https://github.com/" +
                    runner.repository +
                    "/actions/runs/" +
                    job.run_id +
                    "/job/" +
                    job.id
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  data-menu-key="collector-runner-job-log"
                >
                  {t("Open job log")} ↗
                </a>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="cw-empty">
          {t(
            runner.checked_at_ms === null
              ? "No current GitHub job observation."
              : "No matching job was returned in the recent observation window.",
          )}
        </p>
      )}
      {runner.truncated && (
        <p className="cw-note">
          {t(
            "This is a bounded recent snapshot. Additional jobs or steps may be available in GitHub.",
          )}
        </p>
      )}
    </div>
  );
}
