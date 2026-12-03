-- Calls the Messagerie automation endpoint every minute from the database
-- (Supabase pg_cron + pg_net), replacing the GitHub Actions schedule as the
-- main trigger: GitHub runs "*/5" schedules late or not at all (observed in
-- Nov-Dec 2026: 2 to 4 runs a day), which delayed scheduled e-mails,
-- automatic replies and forwards by hours. The GitHub workflow can stay as a
-- backup: every job is deduplicated per minute.
--
-- 1. Once, store the endpoint token (the value of CRON_SECRET_TOKEN in Vercel)
--    in Supabase Vault, from the SQL editor:
--      select vault.create_secret('<CRON_SECRET_TOKEN>', 'messaging_cron_token');
--    To change it later:
--      select vault.update_secret(
--        (select id from vault.secrets where name = 'messaging_cron_token'),
--        '<new token>');
-- 2. Then run this file:
--      psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f scripts/sql/20261203_messaging_cron_scheduler.sql
-- 3. Check: select * from cron.job_run_details order by start_time desc limit 5;
--           select status_code, created from net._http_response order by created desc limit 5;
--    Expect status 202 every minute.
-- Undo: scripts/sql/20261203_messaging_cron_scheduler_rollback.sql
--
-- Idempotent: re-running replaces the jobs (pg_cron upserts by job name).

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'messaging_cron_token'
  ) THEN
    RAISE EXCEPTION
      'Vault secret messaging_cron_token is missing: run step 1 in the header of this file first.';
  END IF;
END $$;

-- defer=1: the endpoint answers 202 straight away and runs the work after the
-- response, so the 10 s HTTP timeout below is never the limit.
SELECT cron.schedule(
  'messaging-email-automation',
  '* * * * *',
  $job$
  SELECT net.http_post(
    url := 'https://invoice-app-v0.vercel.app/api/cron/messaging?scope=email&defer=1',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (
        SELECT decrypted_secret
        FROM vault.decrypted_secrets
        WHERE name = 'messaging_cron_token'
      ),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
  $job$
);

-- pg_cron keeps one row per run: trim it daily (pg_net trims its own table).
SELECT cron.schedule(
  'messaging-cron-history-cleanup',
  '17 3 * * *',
  $job$
  DELETE FROM cron.job_run_details WHERE end_time < NOW() - INTERVAL '3 days';
  $job$
);
