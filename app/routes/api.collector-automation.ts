import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {isSameOrigin} from "../lib/auth.server";
import {requireCollectorOperator} from "../lib/collector-profiles.server";
import {collectorScope} from "../lib/collector-policy.server";
import {installationTenant} from "../lib/installation-identity.server";
import {readBackupJson} from "../lib/network-config-backup.server";
import {backupScheduleBoard,saveBackupSchedule} from "../lib/network-backup-schedule.server";
import {collectorAlertBoard,saveCollectorAlertSettings} from "../lib/collector-offline-alerts.server";
import type {CollectorAutomationEnv} from "../lib/collector-automation.server";
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as CollectorAutomationEnv,staff=await requireCollectorOperator(env,request),query=new URL(request.url).searchParams;
 collectorScope(await installationTenant(env),query.get("isp"));
 if(query.get("view")==="backups")return reply(await backupScheduleBoard(env,staff));
 if(query.get("view")==="alerts")return reply(await collectorAlertBoard(env,staff));
 return reply({success:false,error:"Choose a collector automation view."},400);
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return reply({success:false,error:"Same-origin POST required."},403);
 if(!request.headers.get("Content-Type")?.startsWith("application/json"))return reply({success:false,error:"JSON required."},415);
 const env=context.cloudflare.env as CollectorAutomationEnv,staff=await requireCollectorOperator(env,request),body=await readBackupJson(request,8192),tenant=await installationTenant(env);
 collectorScope(tenant,new URL(request.url).searchParams.get("isp"));collectorScope(tenant,body.isp);
 if(body.operation==="backup-schedule")return reply(await saveBackupSchedule(env,staff,body));
 if(body.operation==="host-alert-settings")return reply(await saveCollectorAlertSettings(env,staff,body));
 return reply({success:false,error:"Unknown collector automation operation."},400);
}
