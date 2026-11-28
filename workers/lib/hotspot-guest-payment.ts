import {readGatewayTenant} from "./gateway-credential-vault";

/**
 * After a committed provider settlement, prepare a guest order for review.
 * Payment evidence comes solely from existing ledgers. No router write, login
 * secret, KYC data, new invoice, expiry calculation or activation occurs here.
 */
export async function recordGuestHotspotVerifiedPayment(db:D1Database,paymentId:number){
 if(!Number.isSafeInteger(paymentId)||paymentId<=0)return false;
 const tenantId=await readGatewayTenant(db);
 if(!tenantId)return false;
 const [update]=await db.batch([
  db.prepare(`UPDATE hotspot_guest_orders AS g SET status='payment_verified',payment_id=?,payment_verified_at=unixepoch()
   WHERE g.tenant_id=? AND g.status='pending_payment' AND g.payment_id IS NULL
    AND EXISTS(SELECT 1 FROM nms_connection_tenant t WHERE t.singleton=1 AND t.tenant_id=g.tenant_id)
    AND EXISTS(SELECT 1 FROM payments p JOIN payment_settlements s ON s.payment_id=p.id
       JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
       JOIN customers c ON c.id=p.customer_id AND c.archived_at IS NULL
      WHERE p.id=? AND p.invoice_id=g.invoice_id AND p.customer_id=g.customer_id
       AND s.invoice_id=i.id AND s.customer_id=c.id AND i.archived_at IS NULL
       AND i.status='paid' AND p.approved_at IS NOT NULL AND p.payment_status='completed'
       AND s.status IN ('auto_settled','manual_settled') AND s.verified_at IS NOT NULL
       AND s.verification_source LIKE 'provider-server-verify:%'
       AND CAST(ROUND(p.amount*100) AS INTEGER)=g.quoted_price_minor
       AND CAST(ROUND(i.amount*100) AS INTEGER)=g.quoted_price_minor
       AND COALESCE(p.discount_amount,0)=0 AND COALESCE(p.advance_amount,0)=0)`)
   .bind(paymentId,tenantId,paymentId),
  db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
   SELECT NULL,'hotspot.guest.payment_verified','network','guest_hotspot',CAST(id AS TEXT),?
   FROM hotspot_guest_orders WHERE tenant_id=? AND payment_id=? AND changes()=1`)
   .bind(JSON.stringify({paymentId,provisioned:false}),tenantId,paymentId),
 ]);
 return Number(update?.meta?.changes||0)===1;
}
