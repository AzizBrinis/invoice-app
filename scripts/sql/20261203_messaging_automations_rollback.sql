-- Rollback for 20261203_messaging_automations.sql (deploy the previous app first).
-- Drops the automation rules and their history. The new app keeps the old
-- auto-reply cursor ("lastInboxAutoReplyUid") in step with the new one, so the
-- previous app resumes without replying again to mail already handled.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DROP TABLE IF EXISTS public."MessagingAutomationLog";
DROP TABLE IF EXISTS public."MessagingAutomationRule";

ALTER TABLE public."MessagingInboxSyncState"
  DROP COLUMN IF EXISTS "lastInboxAutomationUid";

DROP INDEX IF EXISTS public."MessagingScheduledEmail_pending_due_idx";

ALTER TABLE public."MessagingScheduledEmail"
  DROP COLUMN IF EXISTS "nextAttemptAt",
  DROP COLUMN IF EXISTS "attempts";

COMMIT;
