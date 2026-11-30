import type {StaffSession} from "./auth.server";
import {featureEnabled} from "./enterprise-controls.server";
import {hardwareAccess} from "./hardware-permissions.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";

// Estimate the 30-day non-renewal rate among invoices still unpaid on their
// due date. Train only on completed observation windows. Never change service.
const renewalQuery=`WITH invoice_history AS (
 SELECT i.id,i.amount,date(i.due_date) due,
 SUM(CASE WHEN date(p.payment_date)<=date(i.due_date) THEN p.amount+coalesce(p.discount_amount,0) ELSE 0 END) paid_on_due,
 SUM(CASE WHEN date(p.payment_date)<=date(i.due_date,'+30 days') THEN p.amount+coalesce(p.discount_amount,0) ELSE 0 END) paid_by_end
 FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN payments p ON p.invoice_id=i.id
 AND p.customer_id=i.customer_id AND p.payment_status='completed'
 WHERE i.archived_at IS NULL AND i.amount>0 AND date(i.due_date) BETWEEN date('now','-180 days') AND date('now','-31 days')
 GROUP BY i.id
) SELECT count(*) samples,coalesce(sum(paid_by_end<amount),0) missed FROM invoice_history WHERE paid_on_due<amount`;

const opticalQuery=`WITH observations AS (
 SELECT o.rx_power_dbm current_rx,json_extract(s.snapshot_json,'$.rx_power_dbm') previous_rx,
 (SELECT max(threshold) FROM nms_alert_rules a WHERE a.rule_type='onu_power' AND a.is_enabled=1 AND
 (a.branch_id IS NULL OR a.branch_id=d.branch_id) AND (a.pop_id IS NULL OR a.pop_id=d.pop_id)) threshold
 FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id JOIN nms_olt_onu_previous_snapshots s ON s.onu_id=o.id
 WHERE o.status='online' AND o.serial_number<>'' AND json_valid(s.snapshot_json)
 AND json_extract(s.snapshot_json,'$.serial_number')=o.serial_number AND json_extract(s.snapshot_json,'$.status')='online'
 AND julianday(o.last_seen_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')
 AND julianday(json_extract(s.snapshot_json,'$.last_seen_at')) BETWEEN julianday(o.last_seen_at,'-1 hour') AND julianday(o.last_seen_at,'-1 second')
) SELECT count(*) samples,coalesce(sum(current_rx>threshold AND 2*current_rx-previous_rx<=threshold),0) at_risk
 FROM observations WHERE typeof(previous_rx) IN ('integer','real') AND typeof(current_rx) IN ('integer','real') AND threshold IS NOT NULL`;

export async function dashboardForecasts(env:PaymentPolicyEnv,staff:StaffSession,billing:boolean,network:boolean){
 if((!billing&&!network)||!await featureEnabled(env,"churn_optical"))return null;
 // These aggregates describe the installation. Only its unscoped administrator can view them.
 if(!(await hardwareAccess(env.DB,staff)).head||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(staff.staffId).first())return null;
 const [renewals,optical]=await Promise.all([
  billing?env.DB.prepare(renewalQuery).first<{samples:number;missed:number}>():null,
  network?env.DB.prepare(opticalQuery).first<{samples:number;at_risk:number}>():null
 ]);
 return {renewals,optical};
}
