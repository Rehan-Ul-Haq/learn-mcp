-- 0010: REMINDERS WITHOUT EMAIL
--
-- A server without a sending domain still reminds: the order card and the
-- dashboard show it, marked as not emailed. That needs a result of its own,
-- because nothing failed.

ALTER TABLE order_reminders DROP CONSTRAINT order_reminders_result_check;
ALTER TABLE order_reminders ADD CONSTRAINT order_reminders_result_check
  CHECK (result IN ('sent', 'partly', 'failed', 'nobody', 'over_limit', 'email_off'));

COMMENT ON COLUMN order_reminders.result IS 'sent, partly (some managers), failed, nobody (no manager to tell), over_limit (too many that day), email_off (this server sends no email).';
