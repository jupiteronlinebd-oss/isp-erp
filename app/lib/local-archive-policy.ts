export const defaultArchiveDays=1095;
export const defaultDiskThreshold=90;
export type ArchiveMode="preset"|"custom"|"lifetime"|"inherit"|"legacy";
export type ArchivePolicy={retention_mode:ArchiveMode;retention_days:number;disk_threshold_percent:number};
export const retentionChoices=[
 {days:1095,label:"3 Years / 1,095 Days (default · safety margin)"},
 {days:548,label:"1.5 Years / 548 Days (compliance policy minimum)"},
 {days:730,label:"2 Years / 730 Days"},
];
export function effectiveArchivePolicy(local:ArchivePolicy,main:ArchivePolicy){
 if(local.retention_mode==="inherit"||local.retention_mode==="legacy"&&main.retention_mode!=="legacy")return main;
 if(local.retention_mode==="legacy")return {...main,retention_days:Math.min(local.retention_days,main.retention_days)};
 return local;
}
