// Compare the whole schedule, not only edited fields. Both entry points read
// values and their equality token from the same row in one query.
export const BILLING_SCHEDULE_REVISION_SQL = "json_array(generation_mode,fixed_billing_day,invoice_due_day,enabled,billing_day,due_day,billing_hour,billing_minute,notify_sms,notify_email,updated_at)";
