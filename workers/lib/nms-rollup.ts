import {canWriteD1Telemetry} from "../../app/lib/storage-governance.server";

/** Copy older raw NMS observations into permanent buckets. Raw history is never deleted. */
export async function rollupNmsMetrics(db:D1Database):Promise<void>{
  if(!await canWriteD1Telemetry(db))return;
  await db.prepare(`INSERT OR IGNORE INTO nms_metric_hourly(device_id,entity_kind,entity_key,metric_key,bucket_at,avg_value,min_value,max_value,sample_count)
    SELECT device_id,entity_kind,entity_key,metric_key,strftime('%Y-%m-%d %H:00:00',source_timestamp),AVG(metric_value),MIN(metric_value),MAX(metric_value),COUNT(*)
    FROM nms_metric_samples WHERE metric_value IS NOT NULL AND source_timestamp<datetime('now','-30 days')
    GROUP BY device_id,entity_kind,entity_key,metric_key,strftime('%Y-%m-%d %H:00:00',source_timestamp)`).run();
  if(!await canWriteD1Telemetry(db))return;
  await db.prepare(`INSERT OR IGNORE INTO nms_metric_daily(device_id,entity_kind,entity_key,metric_key,bucket_date,avg_value,min_value,max_value,sample_count)
    SELECT device_id,entity_kind,entity_key,metric_key,date(source_timestamp),AVG(metric_value),MIN(metric_value),MAX(metric_value),COUNT(*)
    FROM nms_metric_samples WHERE metric_value IS NOT NULL AND source_timestamp<datetime('now','-30 days')
    GROUP BY device_id,entity_kind,entity_key,metric_key,date(source_timestamp)`).run();
}
