/**
 * Pure schedule evaluator. Cloudflare cron timestamps are UTC while backup
 * preferences are interpreted in Asia/Dhaka (UTC+06:00, no DST).
 *
 * This does not start backups. A production coordinator must gate execution
 * on successful isolated restore certification and an explicit activation flag.
 */
export type BackupScheduleSettings = {
  daily_enabled: number | boolean;
  weekly_enabled: number | boolean;
  monthly_enabled: number | boolean;
  daily_hour: number;
  daily_minute: number;
  weekly_day: number; // 0 Sunday ... 5 Friday
  monthly_day: number; // 1 ... 28
  timezone: string;
};
export type BackupScheduleType = "daily" | "weekly" | "monthly";
export type BackupScheduleDecision = {
  localDate: string;
  localTime: string;
  types: BackupScheduleType[];
};

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export function evaluateBackupSchedule(
  scheduledAt: Date, settings: BackupScheduleSettings,
): BackupScheduleDecision {
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("Invalid scheduled timestamp");
  if (settings.timezone !== "Asia/Dhaka") throw new Error("Unsupported backup timezone");
  if (![settings.daily_hour, settings.daily_minute, settings.weekly_day, settings.monthly_day].every(Number.isInteger) ||
      settings.daily_hour < 0 || settings.daily_hour > 23 ||
      settings.daily_minute < 0 || settings.daily_minute > 59 ||
      settings.weekly_day < 0 || settings.weekly_day > 6 ||
      settings.monthly_day < 1 || settings.monthly_day > 28) {
    throw new Error("Invalid backup schedule settings");
  }
  const local = new Date(scheduledAt.getTime() + DHAKA_OFFSET_MS);
  const hour = local.getUTCHours();
  const minute = local.getUTCMinutes();
  const date = local.toISOString().slice(0, 10);
  const time = local.toISOString().slice(11, 16);
  const types: BackupScheduleType[] = [];
  if (hour === settings.daily_hour && minute === settings.daily_minute) {
    if (settings.daily_enabled === true || settings.daily_enabled === 1) types.push("daily");
    if (local.getUTCDay() === settings.weekly_day &&
        (settings.weekly_enabled === true || settings.weekly_enabled === 1)) types.push("weekly");
    if (local.getUTCDate() === settings.monthly_day &&
        (settings.monthly_enabled === true || settings.monthly_enabled === 1)) types.push("monthly");
  }
  return { localDate: date, localTime: time, types };
}
