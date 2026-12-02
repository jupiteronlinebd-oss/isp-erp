// Partial additive migrations must not turn typed jobs into ordinary sync jobs.
export async function mikrotikOperationMetadataSchema(db:D1Database){
  return !!await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='mikrotik_agent_command_metadata'").first();
}
export async function mikrotikOperationSchema(db:D1Database){
  const row=await db.prepare(`SELECT
    (SELECT count(*) FROM pragma_table_info('mikrotik_agent_command_metadata') WHERE name IN
      ('command_id','tenant_id','request_id','kind','router_id','customer_id','username','control_version','customer_updated_at','profile_snapshot','package_id_snapshot','caller_id','session_id','session_incarnation','session_uptime_seconds','requested_by_staff_id','authorized_at_ms','expires_at_ms','claim_token','claimed_token_hash','outcome','receipt_json'))=22
    AND (SELECT count(*) FROM pragma_table_info('mikrotik_agent_session_observations') WHERE name IN
      ('tenant_id','router_id','customer_id','username','session_id','incarnation','uptime_seconds','observed_at_ms','active'))=9 AS ready`).first<{ready:number}>();
  return row?.ready===1;
}
