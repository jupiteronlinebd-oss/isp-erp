import { useEffect, useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { useUiLanguage } from "../lib/use-ui-language";
import "../styles/staff-permission-matrix.css";

type Role = { role_key: string; role_name: string };
type Staff = { id: number; name: string; email: string; role: string; is_active: number; assigned_roles: string | null };
type Permission = { permission_key: string; module: string; action: string; description: string | null };
type RolePermission = Permission & { role_key: string; allowed: number };
type StaffPermission = Permission & { effective: boolean; role_granted: number; override_allowed: number | null };
type StaffMatrix = { staff: Staff; canManage: boolean; permissions: StaffPermission[] };
type Change = { permission_key: string; allowed: boolean };
type Mode = "inherit" | "allow" | "deny";
type AccessLevel = "none" | "read" | "write" | "full";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session || !["admin", "super_admin"].includes(session.role)) {
    throw new Response("Administrator permission required", { status: 403 });
  }
  const [roles, staff, permissions] = await Promise.all([
    env.DB.prepare("SELECT role_key,role_name FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name").all<Role>(),
    env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.is_active,GROUP_CONCAT(r.role_key) AS assigned_roles FROM staff s LEFT JOIN staff_role_assignments a ON a.staff_id=s.id LEFT JOIN roles r ON r.id=a.role_id GROUP BY s.id ORDER BY s.name").all<Staff>(),
    env.DB.prepare("SELECT p.permission_key,p.module,p.action,p.description,r.role_key,COALESCE(rp.allowed,0) AS allowed FROM permissions p CROSS JOIN roles r LEFT JOIN role_permissions rp ON rp.permission_id=p.id AND rp.role_id=r.id WHERE r.role_key NOT IN ('admin','super_admin') ORDER BY r.role_name,p.module,p.action").all<RolePermission>()
  ]);
  return { roles: roles.results, staff: staff.results, permissions: permissions.results };
}

const readActions = new Set(["view", "read", "list", "search", "history", "report", "status"]);
const writeActions = new Set(["create", "add", "update", "edit", "upload", "record"]);
function presetAllows(action: string, level: AccessLevel): boolean {
  const exact = action.trim().toLowerCase();
  return level === "full" || (level !== "none" && readActions.has(exact)) ||
    (level === "write" && writeActions.has(exact));
}
const matches = (filter: string, ...values: (string | null)[]) =>
  values.join(" ").toLowerCase().includes(filter.trim().toLowerCase());
const protectedRole = (role: string) => role === "admin" || role === "super_admin";
function group<T extends Permission>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const entries = groups.get(row.module);
    if (entries) entries.push(row); else groups.set(row.module, [row]);
  }
  return [...groups];
}
async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const rsp = await fetch(url, { credentials: "same-origin", ...init });
  const result = await rsp.json() as T & { success?: boolean; error?: string };
  if (!rsp.ok || !result.success) throw new Error(result.error || "Could not complete the request");
  return result;
}

export default function StaffPermissionsPage() {
  const { t } = useUiLanguage();
  const { roles, staff, permissions } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const [tab, setTab] = useState<"staff" | "roles">("staff");
  const [staffId, setStaffId] = useState("");
  const [staffFilter, setStaffFilter] = useState("");
  const [filter, setFilter] = useState("");
  const [assignedRole, setAssignedRole] = useState("");
  const [roleKey, setRoleKey] = useState(roles[0]?.role_key || "");
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [matrix, setMatrix] = useState<StaffMatrix | null>(null);
  const [generation, setGeneration] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (tab !== "staff" || !staffId) return;
    const controller = new AbortController();
    setLoading(true);
    setMatrix(null);
    void requestJson<StaffMatrix>("/api/hrm/staff-permissions?" + new URLSearchParams({ staff_id: staffId }), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setMatrix(result); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load employee permissions"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [generation, staffId, tab]);

  async function update(url: string, body: Record<string, unknown>, onSuccess: () => void) {
    setSaving(true); setError(""); setNotice("");
    try {
      const value = await requestJson<{ message?: string }>(url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      setNotice(value.message || "Saved successfully");
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save settings");
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || revalidator.state === "loading";
  const selected = staff.find(person => String(person.id) === staffId);
  const current = matrix && String(matrix.staff.id) === staffId ? matrix : null;
  const assigned = assignedRole || roles[0]?.role_key || "";
  const roleRows = permissions.filter(p => p.role_key === roleKey);
  const changes: Change[] = roleRows.flatMap(p => {
    const value = draft[p.permission_key];
    return typeof value === "boolean" && value !== (Number(p.allowed) === 1)
      ? [{ permission_key: p.permission_key, allowed: value }]
      : [];
  });
  const filteredStaff = staff.filter(s => matches(staffFilter, s.name, s.email, s.role, s.assigned_roles));
  const filterRows = <T extends Permission,>(rows: T[]) =>
    rows.filter(p => matches(filter, p.permission_key, p.module, p.action, p.description));
  const canAssign = selected && Boolean(selected.is_active) && !protectedRole(selected.role);
  const staffMatrixEditable = Boolean(current?.canManage) && !busy && !loading;

  return <section className="staff-matrix">
    <header className="staff-matrix-header">
      <span>{t("Security")}</span>
      <h1>{t("Staff Roles & Permissions")}</h1>
      <p>{t("Assign roles, review effective access, and manage granular permission overrides in one place.")}</p>
    </header>
    {notice && <p className="staff-matrix-status" role="status">{t(notice)}</p>}
    {error && <p className="staff-matrix-error" role="alert">{t(error)}</p>}
    <nav className="staff-matrix-toolbar" aria-label={t("User management sections")}>
      <button type="button" disabled={busy} aria-pressed={tab === "staff"} onClick={() => { setTab("staff"); setFilter(""); setError(""); }}>{t("Application Users")}</button>
      <button type="button" disabled={busy} aria-pressed={tab === "roles"} onClick={() => { setTab("roles"); setFilter(""); setError(""); }}>{t("User Roles & Permissions")}</button>
    </nav>

    {tab === "staff" && <>
      <section className="staff-matrix-card">
        <h2>{t("Staff and role assignments")}</h2>
        <p>{t("Protected administrator accounts cannot be altered here. Passwords are never displayed.")}</p>
        <div className="staff-matrix-toolbar">
          <label>{t("Search staff")}<input value={staffFilter} onChange={event => setStaffFilter(event.target.value)} /></label>
          <label>{t("Staff member")}<select disabled={busy} value={staffId} onChange={event => {
            setStaffId(event.target.value); setMatrix(null); setFilter(""); setError(""); setNotice("");
          }}>
            <option value="">{t("Select staff")}</option>
            {selected && !filteredStaff.some(s => s.id === selected.id) && <option value={selected.id}>{selected.name} · {selected.email}</option>}
            {filteredStaff.map(person => <option key={person.id} value={person.id}>{person.name} · {person.email}</option>)}
          </select></label>
          <label>{t("Role")}<select disabled={busy || !canAssign} value={assigned} onChange={event => setAssignedRole(event.target.value)}>
            {roles.map(role => <option key={role.role_key} value={role.role_key}>{role.role_name}</option>)}
          </select></label>
          <button type="button" disabled={!canAssign || !assigned || busy} onClick={() => {
            if (!window.confirm(t("Replace existing role assignments for this staff member? Individual overrides remain unchanged."))) return;
            void update("/api/staff/roles", { staff_id: Number(staffId), role_key: assigned }, () => { void revalidator.revalidate(); setGeneration(n => n + 1); });
          }}>{t("Assign Role")}</button>
        </div>
        <div className="staff-matrix-scroll">
          <table>
            <thead><tr><th scope="col">{t("Staff")}</th><th scope="col">{t("Current Role")}</th><th scope="col">{t("Status")}</th></tr></thead>
            <tbody>{filteredStaff.map(person => <tr key={person.id}>
              <th scope="row">{person.name}<small>{person.email}</small></th>
              <td>{protectedRole(person.role) ? person.role : person.assigned_roles || t("Not assigned")}</td>
              <td>{person.is_active ? t("Active") : t("Inactive")}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>
      {staffId && <section className="staff-matrix-card" aria-busy={loading || saving}>
        <h2>{t("Individual permission matrix")}{selected ? " · " + selected.name : ""}</h2>
        {loading && <p role="status">{t("Loading permissions…")}</p>}
        {current && <>
          <p>{t("Inherit follows assigned roles. Allow or Deny applies to this employee only. Branch and POP restrictions still apply.")}</p>
          {!current.canManage && <p>{t("This account is read-only in the permission matrix.")}</p>}
          <label className="staff-matrix-filter">{t("Find a permission")}<input value={filter} onChange={event => setFilter(event.target.value)} /></label>
          {group(filterRows(current.permissions)).map(([module, items]) => <div className="staff-matrix-group" key={module}>
            <h3>{module}</h3>
            {items.map(p => <div className="staff-matrix-row" key={p.permission_key}>
              <div><strong>{p.action}</strong><small>{p.permission_key}{p.description ? " · " + p.description : ""}</small></div>
              <span className="staff-matrix-badge">{p.effective ? t("Effective: Allowed") : t("Effective: Denied")}</span>
              <select aria-label={t("Override") + ": " + p.permission_key} disabled={!staffMatrixEditable}
                value={p.override_allowed === null ? "inherit" : p.override_allowed === 1 ? "allow" : "deny"}
                onChange={event => void update("/api/hrm/staff-permissions", {
                  staff_id: Number(staffId), permission_key: p.permission_key, mode: event.target.value as Mode
                }, () => setGeneration(n => n + 1))}>
                <option value="inherit">{t("Inherit")}</option><option value="allow">{t("Allow")}</option><option value="deny">{t("Deny")}</option>
              </select>
            </div>)}
          </div>)}
        </>}
      </section>}
    </>}

    {tab === "roles" && <section className="staff-matrix-card">
      <h2>{t("Role permission matrix")}</h2>
      <p>{t("Changes are staged until you save. Review sensitive actions individually. Permission changes are audited.")}</p>
      <div className="staff-matrix-toolbar">
        <label>{t("Choose role")}<select disabled={busy} value={roleKey} onChange={event => {
          if (changes.length && !window.confirm(t("Discard unsaved changes for this role?"))) return;
          setRoleKey(event.target.value); setDraft({});
        }}>
          {roles.map(role => <option key={role.role_key} value={role.role_key}>{role.role_name}</option>)}
        </select></label>
        <label>{t("Find a permission")}<input value={filter} onChange={event => setFilter(event.target.value)} /></label>
        <button type="button" disabled={!changes.length || busy} onClick={() => setDraft({})}>{t("Discard changes")}</button>
        <button type="button" disabled={!changes.length || changes.length > 200 || busy}
          onClick={() => void update("/api/roles/permissions", { role_key: roleKey, changes }, () => { void revalidator.revalidate(); setDraft({}); })}
        >{t("Save changes")} ({changes.length})</button>
      </div>
      {changes.length > 200 && <p role="alert">{t("Save at most 200 changes per update.")}</p>}
      {group(filterRows(roleRows)).map(([module, items]) => <div className="staff-matrix-group" key={module}>
        <div className="staff-matrix-toolbar">
          <h3>{module}</h3>
          <select aria-label={t("Access preset") + ": " + module} value="" disabled={busy} onChange={event => {
            const level = event.target.value as AccessLevel;
            if (!level || (level === "full" && !window.confirm(t("Stage all permissions for this module, including sensitive actions?")))) return;
            setDraft(old => {
              const next = { ...old };
              for (const p of roleRows.filter(row => row.module === module)) next[p.permission_key] = presetAllows(p.action, level);
              return next;
            });
          }}>
            <option value="">{t("Stage module preset")}</option>
            <option value="none">{t("No Access")}</option><option value="read">{t("Read")}</option>
            <option value="write">{t("Write")}</option><option value="full">{t("Full")}</option>
          </select>
        </div>
        {items.map(p => <div className="staff-matrix-row" key={p.permission_key}>
          <div><strong>{p.action}</strong><small>{p.permission_key}{p.description ? " · " + p.description : ""}</small></div>
          <label className="staff-matrix-check">
            <input type="checkbox" aria-label={t("Allow") + ": " + p.permission_key}
              disabled={busy} checked={draft[p.permission_key] ?? Number(p.allowed) === 1}
              onChange={event => setDraft(old => ({ ...old, [p.permission_key]: event.target.checked }))} />
            {t("Allow")}
          </label>
        </div>)}
      </div>)}
      {!filterRows(roleRows).length && <p>{t("No matching permissions")}</p>}
    </section>}
  </section>;
}
