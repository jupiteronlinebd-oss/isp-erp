import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { columnNames } from "../lib/list-layout";
import { listActionGranted, readListLayout } from "../lib/list-layout.server";
import { findVerifiedSessionCustomers, parseSessionSearch } from "../lib/online-client-monitoring.server";
import { destinations } from "../lib/ui-catalog";
import { sidebarPublication, staffProjection } from "../lib/ui-settings.server";
import { hardwareAccess } from "../lib/hardware-permissions.server";
import type { HardwareAccess, HardwareRight } from "../lib/hardware-permissions";
import { centralControls, featureEnabled } from "../lib/enterprise-controls.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
import type { UiNavItem } from "../lib/ui-types";

type Match = { label: string; href: string };
export type SearchGroup = { category: string; matches: Match[] };
type Row = { id: number; label: string };
const headers = { "Cache-Control": "private, no-store" };

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request, false, { throwOnError: true });
  if (!staff) return Response.json({ error: "Staff login required" }, { status: 401, headers });
  const term = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (term.length < 2 || term.length > 80) return Response.json({ groups: [] }, { headers });

  const db = env.DB;
  const checkRoute = (context as { routePermission?: (path: string, method: string) => string | null }).routePermission;
  const [snapshot, controls] = await Promise.all([sidebarPublication(env),centralControls(env)]);
  const ui = await staffProjection(db, staff, snapshot, checkRoute, controls);
  const menu = new Map<string, UiNavItem>();
  function visit(nodes: UiNavItem[]) {
    for (const node of nodes) {
      const path = node.routeKey && destinations[node.routeKey]?.path;
      if (path) menu.set(path, node);
      visit(node.children);
    }
  }
  visit(ui.navigation.items);
  const may = (permission: string) => hasPermission(staff, permission);
  const admin = staff.role === "admin" || staff.role === "super_admin";
  const customerScope = admin ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeBindings = admin ? [] : [staff.staffId];
  const pattern = "%" + term.replace(/[!%_]/g, char => "!" + char) + "%";
  const pending: Promise<SearchGroup>[] = [];
  function query(category: string, sql: string, bindings: (string | number)[], link: (row: Row) => string) {
    pending.push(db.prepare(`SELECT id,label FROM (${sql}) ORDER BY label COLLATE NOCASE,id LIMIT 5`).bind(...bindings).all<Row>()
      .then(({ results }) => ({ category, matches: results.map(row => ({ label: row.label, href: link(row) })) })));
  }

  if (may("customers.view") && menu.has("/customers")) {
    const layouts = await Promise.all((["clients","billing"] as const).map(async list => ({
      list, layout: await mergeTable(db, list, await readListLayout(db, list), await tableSettings(db, list))
    })));
    const show = (...labels: string[]) => layouts.every(({ list, layout }) => labels.every(label => {
      const index = columnNames[list].indexOf(label);
      const field = index < 0 ? undefined : layout.items.find(item => item.id === "c" + index);
      return !field || field.enabled && (!field.permission || may(field.permission)) && (!field.resourcePermission || may(field.resourcePermission));
    }));
    const canOpen = layouts.every(({layout}) => listActionGranted(staff, layout, "profile") && layout.items.find(i => i.id === "profile")?.enabled !== false);
    const fields = [
      ["Clients", "Customer Name", "c.name"], ["Clients", "Customer Code", "c.client_code"],
      ["PPPoE", "ID / PPPoE Username", "c.username"],
      ["Mobile", "Mobile Number", "COALESCE(NULLIF(c.mobile_number,''),c.phone)"]
    ] as const;
    if (canOpen) for (const [category, label, column] of fields) {
      if (!show(label) || category === "PPPoE" && !show("ID / PPPoE")) continue;
      query(category, `SELECT c.id, ${column} AS label FROM customers c WHERE c.archived_at IS NULL AND ${column} LIKE ? ESCAPE '!'${customerScope}`,
        [pattern, ...scopeBindings], row => "/customers/" + row.id);
    }
    if (menu.has("/network/online-clients") && (admin || may("network.nms.view")) && show("Server","M.Status / Last Seen")) {
      const search = parseSessionSearch(term, show("Device MAC / Serial"));
      if (search) pending.push(findVerifiedSessionCustomers(db, search, {staffId:staff.staffId,allBranches:admin})
        .then(({ids}) => ({category:search.kind.toUpperCase(),matches:ids.length ? [{label:term,href:"/network/online-clients?q="+encodeURIComponent(term)}] : []})));
    }
  }

  if (may("billing.view") && (menu.has("/billing") || menu.has("/billing/list"))) {
    query("Invoices", "SELECT i.id,i.invoice_number AS label FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.invoice_number LIKE ? ESCAPE '!'"+customerScope,
      [pattern, ...scopeBindings], row => "/billing?q="+encodeURIComponent(row.label));
  }
  if (admin && menu.has("/support")) {
    query("Tickets", "SELECT id,ticket_number AS label FROM tickets WHERE ticket_number LIKE ? ESCAPE '!' OR subject LIKE ? ESCAPE '!'",
      [pattern,pattern], row => "/support?ticket="+row.id+"#ticket-"+row.id);
  }
  const searchOlts=menu.has("/network/olt-dashboard")&&may("network.olt.view");
  const searchRouters=menu.has("/modules/mikrotik")&&may("network.mikrotik.view");
  if(searchOlts||searchRouters){
    // A failed grant read suppresses hardware results only.
    const hardware=await hardwareAccess(db,staff).catch(():HardwareAccess=>({head:false,grants:[]}));
    function deviceScope(right:HardwareRight){
      if(hardware.head)return {sql:"",bindings:[] as string[]};
      const grants=hardware.grants.filter(g=>g.grants_json===null||JSON.parse(g.grants_json).includes(right));
      if(!grants.length)return null;
      const locations=grants.map(({branch_id,pop_id})=>({branch_id,pop_id}));
      return {sql:" AND EXISTS (SELECT 1 FROM json_each(?) g WHERE d.branch_id IS json_extract(g.value,'$.branch_id') AND (json_extract(g.value,'$.pop_id') IS NULL OR d.pop_id=json_extract(g.value,'$.pop_id')))",bindings:[JSON.stringify(locations)]};
    }
    const oltScope=searchOlts&&deviceScope("olt.view");
    if(oltScope)query("OLT","SELECT d.id,d.name AS label FROM network_devices d WHERE lower(coalesce(d.device_type,d.type))='olt' AND d.name LIKE ? ESCAPE '!'"+oltScope.sql,
      [pattern,...oltScope.bindings],row=>"/network/olt-dashboard#olt-"+row.id);
    const routerScope=searchRouters&&deviceScope("mikrotik.view");
    if(routerScope&&await featureEnabled(env,"mikrotik_workspace").catch(()=>false))query("Routers","SELECT d.id,d.name AS label FROM erp_mikrotik_routers d WHERE d.is_active=1 AND d.name LIKE ? ESCAPE '!'"+routerScope.sql,
      [pattern,...routerScope.bindings],row=>"/modules/mikrotik#router-"+row.id);
  }
  const settings: Match[] = [];
  for (const [href,node] of menu) {
    if (!(href.startsWith("/settings") || href === "/modules/settings" || href === "/staff-permissions")) continue;
    const label = node.label;
    if ([label.en,label.bn,href].some(v => v.toLowerCase().includes(term.toLowerCase()))) {
      settings.push({label:/[\u0980-\u09ff]/.test(term)?label.bn:label.en,href});
    }
  }
  const grouped = new Map<string, Match[]>();
  for (const { category, matches } of [...await Promise.all(pending), {category:"Settings",matches:settings}]) {
    if (!matches.length) continue;
    const group = grouped.get(category) ?? [];
    for (const match of matches) if (group.length<6 && !group.some(previous => previous.href===match.href)) group.push(match);
    grouped.set(category,group);
  }
  return Response.json({ groups: Array.from(grouped, ([category,matches]) => ({category,matches})) }, {headers});
}
