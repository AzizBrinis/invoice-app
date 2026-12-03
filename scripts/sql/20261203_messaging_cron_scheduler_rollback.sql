-- Stops the once-a-minute database trigger of 20261203_messaging_cron_scheduler.sql.
-- Leaves the extensions and the Vault secret in place (remove the secret from
-- the Supabase dashboard if it is no longer needed).

SELECT cron.unschedule(jobid)
FROM cron.job
WHERE jobname IN ('messaging-email-automation', 'messaging-cron-history-cleanup');
