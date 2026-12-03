import {hardwareRights} from "../lib/hardware-permissions";
import {HardwareMatrix,HardwarePermissionForm} from "./HardwarePermissionForm";
import {popModes,type PopMode} from "../lib/pop-mode";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Form, useActionData, useLocation, useNavigation } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import workspaceStyles from "../styles/operations-workspace.css?inline";

interface Row {
  id: number;
  name: string;
  status: string;
  branch_code?: string;
  pop_code?: string;
  pop_mode?: PopMode;
  branch_id?: number;
  branch_name?: string;
  address?: string;
  contact_person?: string;
  phone?: string;
  pop_count?: number;
  staff_id?: number;
  staff_name?: string;
  pop_name?: string;
}
interface WorkspaceData {
  policies:{scope:string;grants_json:string}[];
  branches: Record<string, unknown>[];
  pops: Record<string, unknown>[];
  staff: Record<string, unknown>[];
  scopes: Record<string, unknown>[];
  headOffice: boolean;
  writableBranches: number[];
}
type Intent =
  | "branch"
  | "pop-create"
  | "branch-status"
  | "pop-assign"
  | "staff-scope"
  | "scope-remove";
interface Editor {
  intent: Intent;
  record?: Row;
}
const titles: Record<Intent, string> = {
  branch: "Add branch",
  "pop-create": "Add POP",
  "branch-status": "Change branch status",
  "pop-assign": "Assign POP",
  "staff-scope": "Assign staff access",
  "scope-remove": "Remove assignment",
};
const symbols = {
  branch:
    "M3 21h18M5 21V7l8-4v18m0-12h6v12M8 9h2m-2 4h2m-2 4h2m7-4h.01M17 17h.01",
  pop: "M12 3v4m-7 5V9h14v3M3 14h5v5H3zm7 0h5v5h-5zm7 0h5v5h-5zM12 9v3",
  signal: "M4 19v-3m5 3v-6m5 6V9m5 10V5",
  staff:
    "M15 19v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m14-6a4 4 0 0 1 3 4v2M9.5 4a3.3 3.3 0 1 0 .01 0zm6 0a3.3 3.3 0 0 1 0 6",
  search: "M20 20l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
  plus: "M12 5v14M5 12h14",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  edit: "m4 16 11-11 4 4L8 20l-5 1zm9-9 4 4",
  close: "m6 6 12 12M18 6 6 18",
};
function Icon({ name }: { name: keyof typeof symbols }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={symbols[name]} />
    </svg>
  );
}
const stateLabel = (s: string) =>
  s === "active" ? "Active" : s === "maintenance" ? "Maintenance" : "Inactive";
function Status({ status }: { status: string }) {
  const { t } = useUiLanguage();
  return (
    <span className="bp-state" data-state={status}>
      {t(stateLabel(status))}
    </span>
  );
}
function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="bp-field">
      <span>
        {label}
        {required && <b aria-hidden="true"> *</b>}
      </span>
      {children}
    </label>
  );
}
function BranchEditor({
  editor,
  grants,
  branches,
  pops,
  staff,
  headOffice,
  onClose,
}: {
  editor: Editor;
  grants: string[];
  branches: Row[];
  pops: Row[];
  staff: Row[];
  headOffice: boolean;
  onClose: () => void;
}) {
  const { t } = useUiLanguage(),
    ref = useRef<HTMLDialogElement>(null);
  const { intent, record } = editor,
    [branch, setBranch] = useState(String(record?.branch_id || ""));
  const nav = useNavigation(),
    location = useLocation(),
    originalKey = useRef(location.key),
    submitted = useRef(false);
  const data = useActionData() as { error?: string } | undefined;
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    if (
      submitted.current &&
      nav.state === "idle" &&
      location.key !== originalKey.current &&
      !data?.error
    )
      onClose();
  }, [nav.state, location.key, data, onClose]);
  const textField = (
    name: string,
    label: string,
    max: number,
    required = false,
  ) => (
    <Field label={t(label)} required={required}>
      <input
        name={name}
        maxLength={max}
        required={required}
        type={name === "phone" ? "tel" : "text"}
        pattern={
          name.endsWith("_code")
            ? "[A-Za-z0-9][A-Za-z0-9_\\-]{1,29}"
            : undefined
        }
      />
    </Field>
  );
  const branchRequired = !headOffice;
  return (
    <dialog
      ref={ref}
      className="bp-dialog"
      aria-labelledby="bp-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="bp-dialog-title">{t(titles[intent])}</h2>
        <button
          type="button"
          className="bp-icon-button"
          onClick={onClose}
          aria-label={t("Close")}
        >
          <Icon name="close" />
        </button>
      </header>
      <Form
        method="post"
        onSubmit={() => {
          submitted.current = true;
        }}
      >
        <input type="hidden" name="intent" value={intent} />
        {record && (
          <p className="bp-selected">
            {record.name || record.staff_name}{" "}
            {record.branch_code || record.pop_code || record.branch_name}
          </p>
        )}
        <fieldset disabled={nav.state !== "idle"}>
          <div className="bp-fields">
            {(intent === "branch" || intent === "pop-create") && (
              <>
                {textField(
                  intent === "branch" ? "branch_code" : "pop_code",
                  intent === "branch" ? "Branch code" : "POP code",
                  30,
                  true,
                )}
                {textField(
                  "name",
                  intent === "branch" ? "Branch name" : "POP name",
                  120,
                  true,
                )}
                {textField("address", "Address", 300)}
                {intent === "branch" && (
                  <>
                    {textField("contact_person", "Contact person", 120)}
                    {textField("phone", "Phone", 30)}
                  </>
                )}
              </>
            )}
            {intent === "branch-status" && (
              <input type="hidden" name="branch_id" value={record?.id} />
            )}
            {intent === "pop-assign" && (
              <input type="hidden" name="pop_id" value={record?.id} />
            )}
            {intent === "scope-remove" && (
              <input type="hidden" name="scope_id" value={record?.id} />
            )}
            {intent === "staff-scope" && (
              <Field label={t("Staff member")} required>
                <select name="staff_id" defaultValue="" required>
                  <option value="">{t("Select staff")}</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {(intent==="pop-create"||intent==="pop-assign")&&<Field label={t("POP mode")} required>
              <select name="pop_mode" defaultValue={record?.pop_mode||"own"}>
                {Object.entries(popModes).map(([key,label])=><option key={key} value={key}>{t(label)}</option>)}
              </select></Field>}
            {["pop-create", "pop-assign", "staff-scope"].includes(intent) && (
              <Field label={t("Branch")} required={branchRequired}>
                <select
                  name="branch_id"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  required={branchRequired}
                >
                  <option value="">
                    {t(branchRequired ? "Select branch" : "Main ISP")}
                  </option>
                  {branches
                    .filter((b) => b.status === "active")
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}
            {intent === "staff-scope" && (
              <Field label={t("POP")}>
                <select key={branch} required={!branch} name="pop_id" defaultValue="">
                  <option value="">{t(branch?"All POPs in branch":"Select direct POP")}</option>
                  {pops
                    .filter((p) => String(p.branch_id??"") === branch)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}
            {["branch", "pop-create", "branch-status"].includes(intent) && (
              <Field label={t("Status")} required>
                <select name="status" defaultValue={record?.status || "active"}>
                  {(intent === "pop-create"
                    ? ["active", "inactive", "maintenance"]
                    : ["active", "inactive"]
                  ).map((s) => (
                    <option key={s} value={s}>
                      {t(stateLabel(s))}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {headOffice&&["branch","branch-status","pop-assign","pop-create"].includes(intent)&&<HardwareMatrix grants={grants}/>}
        </fieldset>
        {submitted.current && data?.error && (
          <p role="alert">{t(data.error)}</p>
        )}
        <footer>
          <button type="button" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="bp-primary" disabled={nav.state !== "idle"}>
            {t(intent === "scope-remove" ? "Remove assignment" : "Save")}
          </button>
        </footer>
      </Form>
    </dialog>
  );
}
export function BranchWorkspace(data: WorkspaceData) {
  const { t, language } = useUiLanguage(),
    { headOffice, writableBranches } = data;
  const [branches, pops, staff, scopes] = [
    data.branches,
    data.pops,
    data.staff,
    data.scopes,
  ].map((list) => list as unknown as Row[]);
  const queryParams=new URLSearchParams(useLocation().search);
  const [tab, setTab] = useState<"branches" | "pops" | "scopes">(queryParams.get("tab")==="pops"?"pops":"branches"),
    [query, setQuery] = useState(""),
    [branchFilter, setFilter] = useState(""),
    [editor, setEditor] = useState<Editor | null>(headOffice&&queryParams.get("create")==="branch"?{intent:"branch"}:null);
  const writable = (b: Row) => headOffice || writableBranches.includes(b.id);
  const fmt = (n: number) =>
    n.toLocaleString(language === "bn" ? "bn-BD" : "en-BD");
  const stats = [
    {
      label: "Branches",
      value: branches.length,
      note: "Active branches",
      part: branches.filter((b) => b.status === "active").length,
      icon: "branch",
      tab: "branches",
    },
    {
      label: "Points of presence",
      value: pops.length,
      note: "Assigned",
      part: pops.filter((p) => p.branch_id).length,
      icon: "pop",
      tab: "pops",
    },
    {
      label: "Active POPs",
      value: pops.filter((p) => p.status === "active").length,
      note: "Maintenance",
      part: pops.filter((p) => p.status === "maintenance").length,
      icon: "signal",
      tab: "pops",
    },
    {
      label: "Assigned staff",
      value: new Set(scopes.map((s) => s.staff_id)).size,
      note: "Assignments",
      part: scopes.length,
      icon: "staff",
      tab: "scopes",
    },
  ] as const;
  const [statusFilter, setStatus] = useState("");
  const [modeFilter, setModeFilter] = useState("");
  function selectTab(next: typeof tab) {
    setTab(next);
    setQuery("");
    setFilter("");
    setStatus("");
    setModeFilter("");
  }
  const selected =
    tab === "branches" ? branches : tab === "pops" ? pops : scopes;
  const rows = selected.filter(
    (r) =>
      (!branchFilter || String(r.branch_id ?? "") === branchFilter) &&
      (!statusFilter || r.status === statusFilter) &&
      (tab !== "pops" || !modeFilter || (r.pop_mode ?? "own") === modeFilter) &&
      [
        r.name,
        r.branch_code,
        r.pop_code,
        r.branch_name,
        r.staff_name,
        r.pop_name,
        r.contact_person,
        r.address,
        r.phone,
      ].some(
        (v) =>
          v && v.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      ),
  );
  const top = [...branches]
    .sort(
      (a, b) =>
        Number(b.pop_count) - Number(a.pop_count) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 5);
  const tabs = [
    ["branches", "Branches", branches.length],
    ["pops", "POPs", pops.length],
    ["scopes", "Staff access", scopes.length],
  ] as const;
  const iconButton = (intent: Intent, r: Row) => (
    <button
      type="button"
      className="bp-icon-button"
      title={t(titles[intent])}
      aria-label={t(titles[intent]) + " · " + (r.name || r.staff_name)}
      onClick={() => setEditor({ intent, record: r })}
    >
      <Icon name={intent === "scope-remove" ? "close" : "edit"} />
    </button>
  );
  return (
    <main className="bp-workspace" data-erp-style="branch-workspace">
      <style>{workspaceStyles}</style>
      {headOffice&&<HardwarePermissionForm policies={data.policies} scopes={[...data.branches.map(b=>({id:"branch:"+b.id,name:"Branch · "+b.name})),...data.pops.map(p=>({id:"pop:"+p.id,name:"POP · "+p.name}))]}/> }
      <header className="bp-mast" data-erp-style="branch-page-header">
        <div>
          <p>
            {t("Organization")} <span>/</span>{" "}
            {t(headOffice ? "Head office" : "My area")}
          </p>
          <h1>{t("Main ISP → Branch → POP")}</h1>
        </div>
        <div className="bp-actions">
          {headOffice && (
            <button
              type="button"
              onClick={() => setEditor({ intent: "branch" })}
              data-erp-style="branch-add"
            >
              <Icon name="plus" />
              {t("Add branch")}
            </button>
          )}
          {(headOffice || writableBranches.length > 0) && (
            <button
              type="button"
              onClick={() => setEditor({ intent: "pop-create" })}
              data-erp-style="pop-add"
            >
              <Icon name="plus" />
              {t("Add POP")}
            </button>
          )}
        </div>
      </header>
      <div className="bp-metrics">
        {stats.map((s, i) => (
          <button
            key={s.icon}
            type="button"
            className={"bp-metric tone-" + i}
            data-erp-style={"branch-summary-" + s.icon}
            onClick={() => {
              selectTab(s.tab);
              if (s.icon === "signal") setStatus("active");
            }}
          >
            <span className="bp-tile-icon">
              <Icon name={s.icon} />
            </span>
            <span>{t(s.label)}</span>
            <strong>{fmt(s.value)}</strong>
            <small>
              {t(s.note)} <b>{fmt(s.part)}</b>
            </small>
          </button>
        ))}
      </div>
      <div className="bp-layout">
        <section
          className="bp-directory bp-panel"
          data-erp-style="branch-directory"
        >
          <div className="bp-panel-title">
            <span className="bp-title-icon">
              <Icon name="branch" />
            </span>
            <h2>{t("Directory")}</h2>
            {headOffice && tab === "scopes" && (
              <button
                className="bp-small"
                onClick={() => setEditor({ intent: "staff-scope" })}
              >
                {t("Assign staff access")}
              </button>
            )}
          </div>
          <nav aria-label={t("Directory")} className="bp-tabs">
            {tabs.map(([id, label, n]) => (
              <button
                key={id}
                aria-pressed={id === tab}
                onClick={() => selectTab(id)}
              >
                {t(label)} <b>{fmt(n)}</b>
              </button>
            ))}
          </nav>
          <div className="bp-filter">
            <label>
              <UnifiedSearchBar aria-label={t("Search directory")} placeholder={t("Search directory")} value={query} onQuery={value => setQuery(value)} />
            </label>
            {tab !== "branches" && (
              <select
                aria-label={t("Branch")}
                value={branchFilter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">{t("All branches")}</option>
                {branches.map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            {tab === "pops" && <select aria-label={t("POP mode")} value={modeFilter} onChange={e=>setModeFilter(e.target.value)}>
              <option value="">{language==="bn"?"সব ধরনের POP":"All POP modes"}</option>
              {Object.entries(popModes).map(([mode,label])=><option key={mode} value={mode}>{t(label)}</option>)}
            </select>}
            {tab !== "scopes" && (
              <select
                aria-label={t("Status")}
                value={statusFilter}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="">{t("All statuses")}</option>
                {(tab === "branches"
                  ? ["active", "inactive"]
                  : ["active", "maintenance", "inactive"]
                ).map((s) => (
                  <option key={s} value={s}>
                    {t(stateLabel(s))}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="bp-table-wrap">
            <table>
              <thead>
                <tr>
                  {(tab === "branches"
                    ? ["Branch", "Contact person", "POPs", "Status", "Action"]
                    : tab === "pops"
                      ? ["POP", "Branch", "Status", "Action"]
                      : ["Staff member", "Branch", "POP", "Action"]
                  ).map((l) => (
                    <th key={l} scope="col">
                      {t(l)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{r.name || r.staff_name}</strong>
                      <small>
                        {[r.branch_code || r.pop_code, r.address]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </td>
                    {tab === "branches" ? (
                      <>
                        <td>
                          {r.contact_person || "—"}
                          <small>{r.phone}</small>
                        </td>
                        <td>
                          <button
                            className="bp-count"
                            aria-label={r.name + " · " + t("POPs")}
                            onClick={() => {
                              selectTab("pops");
                              setFilter(String(r.id));
                            }}
                          >
                            {fmt(r.pop_count || 0)} →
                          </button>
                        </td>
                        <td>
                          <Status status={r.status} />
                        </td>
                        <td>{writable(r) && iconButton("branch-status", r)}</td>
                      </>
                    ) : tab === "pops" ? (
                      <>
                        <td>{r.branch_name || t("Main ISP")}<small>{t(popModes[r.pop_mode||"own"])}</small></td>
                        <td>
                          <Status status={r.status} />
                        </td>
                        <td>{headOffice && iconButton("pop-assign", r)}</td>
                      </>
                    ) : (
                      <>
                        <td>{r.branch_name}</td>
                        <td>{r.pop_name || t("All POPs in branch")}</td>
                        <td>{headOffice && iconButton("scope-remove", r)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && (
            <p className="bp-empty" role="status">
              {t("No matching records")}
            </p>
          )}
          <div className="bp-total">
            {t("Records shown")}{" "}
            <b>
              {fmt(rows.length)} / {fmt(selected.length)}
            </b>
          </div>
        </section>
        <aside className="bp-side">
          <section className="bp-panel" data-erp-style="branch-distribution">
            <div className="bp-panel-title">
              <span className="bp-title-icon">
                <Icon name="pop" />
              </span>
              <h2>{t("POPs by branch")}</h2>
            </div>
            <div className="bp-bars">
              {top.map((b) => (
                <button
                  key={b.id}
                  onClick={() => {
                    selectTab("pops");
                    setFilter(String(b.id));
                  }}
                >
                  <span>{b.name}</span>
                  <b>{fmt(b.pop_count || 0)}</b>
                  <progress
                    value={b.pop_count || 0}
                    max={Math.max(1, Number(top[0]?.pop_count) || 0)}
                  />
                </button>
              ))}
              {!top.length && <p>{t("No branches yet")}</p>}
            </div>
          </section>
          <section className="bp-panel" data-erp-style="pop-status-summary">
            <div className="bp-panel-title">
              <span className="bp-title-icon">
                <Icon name="signal" />
              </span>
              <h2>{t("POP status")}</h2>
            </div>
            <div className="bp-health">
              {["active", "maintenance", "inactive"].map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    selectTab("pops");
                    setStatus(s);
                  }}
                >
                  <Status status={s} />
                  <b>{fmt(pops.filter((p) => p.status === s).length)}</b>
                  <Icon name="arrow" />
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
      {editor && (
        <BranchEditor
          editor={editor}
          grants={editor.record?JSON.parse(data.policies.find(p=>p.scope===(editor.intent==="pop-assign"?"pop:":"branch:")+editor.record?.id)?.grants_json??JSON.stringify(Object.keys(hardwareRights))):[]}
          branches={branches.filter(writable)}
          pops={pops}
          staff={staff}
          headOffice={headOffice}
          onClose={() => setEditor(null)}
        />
      )}
    </main>
  );
}
