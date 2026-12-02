import {collectionAllowedSql} from "./collector-policy.server";

type BackupFamily="device"|"mikrotik";

// Callers supply static SQL identifiers or bound placeholders, never user SQL.
// Automatic jobs retain the authorization of their current schedule revision.
// A queued request is not a grant to start after that authorization is paused.
export function scheduleExecutionSql(family:BackupFamily,idExpression:string,tenantExpression:string,deviceExpression:string){
 return `EXISTS(SELECT 1 FROM network_config_backup_schedule_runs auto_run
  JOIN network_config_backup_schedules auto_schedule ON auto_schedule.tenant_id=auto_run.tenant_id
   AND auto_schedule.family=auto_run.family AND auto_schedule.device_id=auto_run.device_id
  JOIN staff auto_owner ON auto_owner.id=auto_schedule.requested_by
  LEFT JOIN hrm_staff_account_controls auto_controls ON auto_controls.staff_id=auto_owner.id
  WHERE auto_run.id=(${idExpression}) AND auto_run.tenant_id=(${tenantExpression}) AND auto_run.device_id=(${deviceExpression})
   AND auto_run.family='${family}' AND auto_run.status IN ('claimed','queued')
   AND auto_schedule.enabled=1 AND auto_schedule.revision=auto_run.schedule_revision
   AND auto_schedule.last_run_id=auto_run.id AND auto_schedule.respect_collection_pause=1
   AND auto_owner.is_active=1 AND auto_owner.role IN ('admin','super_admin')
   AND coalesce(auto_controls.login_enabled,1)=1 AND coalesce(auto_controls.revoked_after_ms,0)<auto_schedule.authorized_ms
   AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes auto_scope WHERE auto_scope.staff_id=auto_owner.id)
   AND (${collectionAllowedSql(family==="mikrotik"?"inventory":"device","auto_run.device_id")}))`;
}

// Keep existing manually approved transport available before this optional
// migration. A partially installed automatic policy fails closed.
export async function automaticBackupGuard(db:D1Database,family:BackupFamily,idExpression:string,tenantExpression:string,deviceExpression:string,executionCondition="1"){
 const schema=await db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('network_config_backup_schedule_runs','network_config_backup_schedules')").first<{n:number}>();
 if(schema?.n===0)return "1";
 if(schema?.n!==2)return "0";
 return `(NOT EXISTS(SELECT 1 FROM network_config_backup_schedule_runs automatic_origin WHERE automatic_origin.id=(${idExpression}))
  OR ((${scheduleExecutionSql(family,idExpression,tenantExpression,deviceExpression)}) AND (${executionCondition})))`;
}
