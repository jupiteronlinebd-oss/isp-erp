export type RetentionEvidence={status:string;expire_date:string|null;open_tickets:number;recent_tickets:number;connection_status:string|null;offline_since:string|null;last_checked_at:string|null;rx_power_dbm:number|null};
const stamp=(value:string|null)=>value?Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value)?value:value.replace(' ','T')+'Z'):NaN;
/** An explainable review priority, not a statistical probability of cancellation. */
export function retentionPriority(e:RetentionEvidence,now=Date.now()){
 const reasons:string[]=[],status=e.status.toLowerCase();let score=0;
 if(!['active','inactive','suspended'].includes(status))return {score,segment:'review' as const,reasons};
 const day=e.expire_date&&/^\d{4}-\d{2}-\d{2}$/.test(e.expire_date)?Date.parse(e.expire_date+'T12:00:00Z'):NaN;
 const expiry=Number.isFinite(day)&&new Date(day).toISOString().slice(0,10)===e.expire_date?Date.parse(e.expire_date+'T23:59:59+06:00'):NaN;
 const days=Number.isFinite(expiry)?Math.floor((now-expiry)/86400000):0;
 const winBack=status!=='active'&&days>=7;
 if(winBack){score+=45;reasons.push('Inactive service expired at least seven days ago');}
 else if(days>=1){score+=25;reasons.push('Service validity has expired');}
 if(e.open_tickets>=2){score+=20;reasons.push('Two or more support tickets remain open');}
 if(e.recent_tickets>=3){score+=15;reasons.push('Three or more support tickets in the last 30 days');}
 const checked=stamp(e.last_checked_at),offline=stamp(e.offline_since);
 if(e.connection_status==='offline'&&now-checked>=0&&now-checked<=300000&&now-offline>=86400000){score+=15;reasons.push('Fresh telemetry confirms at least 24 hours offline');}
 if(e.rx_power_dbm!==null&&Number.isFinite(e.rx_power_dbm)&&e.rx_power_dbm>=-50&&e.rx_power_dbm< -25){score+=20;reasons.push('Verified fresh ONU optical signal is weaker than −25 dBm');}
 return {score:Math.min(score,100),segment:winBack?'win_back' as const:'at_risk' as const,reasons};
}
