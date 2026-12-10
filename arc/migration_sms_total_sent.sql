ALTER TABLE users ADD COLUMN sms_total_sent INTEGER NOT NULL DEFAULT 0;
WITH otp AS MATERIALIZED (SELECT substr(action_text, instr(action_text, ': ') + 2) AS m, COUNT(*) AS c FROM activity_log WHERE action_text LIKE 'SMS পাঠানো হয়েছে (otp): %' GROUP BY m) UPDATE users SET sms_total_sent = sms_notification_count + COALESCE((SELECT c FROM otp WHERE otp.m = users.mobile), 0);
