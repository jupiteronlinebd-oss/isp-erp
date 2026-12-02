import {runNetworkBackupSchedules,type ScheduledBackupEnv} from "./network-backup-schedule.server";
import {detectCollectorHostOutages} from "./collector-offline-alerts.server";
import {deliverNmsAlerts} from "../../workers/lib/nms-alerts";
import {automationSchema} from "./collector-automation-auth.server";
import {installationTenant} from "./installation-identity.server";
import type {CatalogEnv} from "./collector-profiles.server";

export type CollectorAutomationEnv=ScheduledBackupEnv&CatalogEnv;
export async function runCollectorAutomations(env:CollectorAutomationEnv,scheduledTime:number){
 if(!await automationSchema(env.DB))return {available:false as const};
 const tenant=await installationTenant(env);
 const backups=await runNetworkBackupSchedules(env,scheduledTime);
 const alerts=await detectCollectorHostOutages(env,scheduledTime);
 // Existing dispatcher, restricted to this explicit opt-in policy's host events.
 // It does not drain unrelated device/customer notification queues.
 await deliverNmsAlerts(env.DB,5,"collector_host",tenant);
 return {available:true as const,backups,alerts};
}
