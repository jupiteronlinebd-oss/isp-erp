import assert from "node:assert/strict";
import { canAccessPopSection } from "../app/lib/pop-authorization.server.mjs";

const actor = (role, permissions) => ({ staffId: 1, role, permissions });

assert.equal(canAccessPopSection(null, "list"), false, "unauthenticated request is denied");
assert.equal(canAccessPopSection(undefined, "payments"), false, "missing session is denied");
assert.equal(canAccessPopSection(actor("staff", []), "list"), false, "staff without branch permission is denied");
assert.equal(canAccessPopSection(actor("staff", ["payments.manage"]), "payments"), false,
  "finance permission alone cannot access the POP module");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage"]), "list"), true,
  "branch manager can use non-financial POP sections");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage"]), "funding"), false,
  "branch manager without finance permission cannot use funding");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage", "payments.manage"]), "payments"), true,
  "branch and payment permissions allow payment register access");
assert.equal(canAccessPopSection(actor("staff", ["branches.manage", "billing.manage"]), "settlement"), true,
  "branch and billing permissions allow finance access");
assert.equal(canAccessPopSection(actor("admin", []), "settlement"), true, "admin can use financial sections");
assert.equal(canAccessPopSection(actor("super_admin", []), "payments"), true,
  "super admin can use financial sections");
assert.equal(canAccessPopSection(actor("staff", ["*"]), "funding"), true,
  "explicit wildcard permission is honored");

console.log("PASS: POP authentication and section permission policy");

/* Execute the actual directory aggregate and hierarchy SQL against synthetic data.
 * No production/customer data or device calls. */
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
const route=fs.readFileSync(new URL("../app/routes/branches.tsx",import.meta.url),"utf8");
const directory=fs.readFileSync(new URL("../app/lib/db.ts",import.meta.url),"utf8");
const routerMatch=directory.match(/CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL = `([\s\S]*?)`;/)?.[1];
const rawAggregate=route.match(/WITH mapped AS \([\s\S]*?GROUP BY pop\.id/)?.[0];
assert.ok(routerMatch&&rawAggregate,"use the real canonical directory mapping and aggregate");
const sql=(network,scope)=>rawAggregate.replace('${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}',routerMatch)
 .replace(/\$\{canSeeNetwork\?`([\s\S]*?)`:"NULL"\}/g,(_,v)=>network?v:"NULL")
 .replace('${access("pop.branch_id","pop.id")}',scope);
const db=new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE pops(id,branch_id);
CREATE TABLE packages(id,mikrotik_router_id);
CREATE TABLE customers(id,mikrotik_router_id,package_id,archived_at,status,billing_status);
CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE reseller_wallet_installation(singleton,tenant_id);
CREATE TABLE mikrotik_managed_routers(router_id,tenant_id);
CREATE TABLE customer_connection_state(customer_id,connection_status,last_checked_at);
CREATE TABLE customer_connection_control(customer_id,desired_state,sync_state);
CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
CREATE TABLE config_options(id,category,parent_id,status);
INSERT INTO pops VALUES(1,10),(2,20),(3,NULL),(4,10);
INSERT INTO reseller_wallet_installation VALUES(1,'synthetic');
INSERT INTO erp_mikrotik_routers VALUES(11,1,10,1),(12,1,20,2),(13,1,NULL,3),(14,1,10,1),(15,0,10,1),(16,1,99,1);
INSERT INTO mikrotik_managed_routers VALUES(14,'different-synthetic-tenant');
INSERT INTO packages VALUES(1,11);
INSERT INTO customers VALUES(1,11,NULL,NULL,'active','active'),(2,NULL,1,NULL,'active','active'),(3,11,NULL,NULL,'active','left'),(4,12,NULL,NULL,'active','active'),(5,13,NULL,NULL,'active','active'),(6,14,NULL,NULL,'active','active'),(7,15,NULL,NULL,'active','active'),(8,11,NULL,NULL,'active','active'),(9,11,NULL,'archived','active','active'),(10,16,NULL,NULL,'active','active'),(11,11,NULL,NULL,'active','active');
INSERT INTO customer_network_devices VALUES(8,12,'active');
INSERT INTO customer_connection_state VALUES(1,'online',datetime('now')),(2,'online',datetime('now','-10 minutes')),(11,'offline',datetime('now')),(4,'online',datetime('now')),(5,'online',datetime('now'));
INSERT INTO customer_connection_control VALUES(1,'on','synced'),(2,'off','pending'),(11,'off','synced');
INSERT INTO enterprise_staff_scopes VALUES(42,10,1),(43,NULL,3),(44,10,NULL);
INSERT INTO config_options VALUES(1,'zone',NULL,'active'),(2,'sub-zone',1,'active'),(3,'box',2,'active'),(4,'zone',NULL,'active'),(5,'box',2,'inactive');
`);
try{
 const staffFence="EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=? AND mine.branch_id IS pop.branch_id AND (mine.pop_id IS NULL OR mine.pop_id=pop.id))";
 const run=(network,staff)=>db.prepare(sql(network,staff===null?"1":staffFence)).all(...(staff===null?[]:[staff])).map(row=>({...row}));
 assert.deepEqual(run(true,42),[{id:1,clients:3,online:1,enabled:1,disabled:1}],"scoped POP counts exclude Left, archived, conflicting and foreign routers; stale and pending are not verified");
 assert.deepEqual(run(false,42),[{id:1,clients:3,online:null,enabled:null,disabled:null}],"network details withheld");
 assert.deepEqual(run(true,43),[{id:3,clients:1,online:1,enabled:0,disabled:0}],"direct POP scope works without branch");
 assert.deepEqual(run(true,44).map(x=>x.id),[1,4],"branch scope includes all its POPs and no other branch");
 assert.equal(run(true,99).length,0,"no scope is not global access");
 assert.equal(run(true,null).reduce((n,x)=>n+x.clients,0),5);
 const hierarchy=route.match(/SELECT 1 WHERE\s+\(\? IS NULL OR EXISTS\(SELECT 1 FROM config_options[\s\S]*?category='box'[\s\S]*?status='active'\)\)/)?.[0];
 assert.ok(hierarchy);
 const check=(z,s,b)=>!!db.prepare(hierarchy).get(z,z,s,s,z,b,b,s);
 assert.equal(check(1,2,3),true);
 assert.equal(check(4,2,3),false);
 assert.equal(check(1,2,5),false);
 assert.match(route,/if\(\(sub&&!zone\)\|\|\(box&&!sub\)\)/);
 assert.match(route,/if\(!headOffice\)return Response\.json\(\{error:"Head-office administrator required/);
 assert.match(route,/WHERE id=\? AND zone_id IS \? AND sub_zone_id IS \? AND box_id IS \?/);
 assert.match(route,/pop\.details\.update[\s\S]*?WHERE changes\(\)=1/);
 console.log("PASS: scoped POP counts, verified ON/OFF and presence, location hierarchy and edit guards");
}finally{db.close();}
