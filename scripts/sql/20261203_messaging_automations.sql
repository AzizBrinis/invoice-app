-- Messagerie automations: rule-based automatic replies (saved "standard"
-- responses or a custom message) and conditional forwarding of new inbox
-- e-mails, one idempotent log row per (rule, action, message), a dedicated
-- inbox cursor, and automatic retries of scheduled e-mails that failed before
-- any delivery.
-- Additive and idempotent; safe to re-run. Apply BEFORE deploying the app.
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f scripts/sql/20261203_messaging_automations.sql
-- Rollback: scripts/sql/20261203_messaging_automations_rollback.sql

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public."MessagingAutomationRule" (
  "id" text PRIMARY KEY,
  "userId" text NOT NULL REFERENCES public."User" ("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "position" integer NOT NULL DEFAULT 0,
  "matchMode" text NOT NULL DEFAULT 'all',
  "conditions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "replyEnabled" boolean NOT NULL DEFAULT false,
  "replySavedResponseId" text
    REFERENCES public."MessagingSavedResponse" ("id") ON DELETE SET NULL,
  "replySubject" text NOT NULL DEFAULT '',
  "replyBody" text NOT NULL DEFAULT '',
  "replyFormat" text NOT NULL DEFAULT 'PLAINTEXT',
  "replyCooldownHours" integer NOT NULL DEFAULT 24,
  "forwardEnabled" boolean NOT NULL DEFAULT false,
  "forwardRecipients" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "stopProcessing" boolean NOT NULL DEFAULT false,
  "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt" timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT "MessagingAutomationRule_matchMode_check"
    CHECK ("matchMode" IN ('all', 'any')),
  CONSTRAINT "MessagingAutomationRule_replyFormat_check"
    CHECK ("replyFormat" IN ('PLAINTEXT', 'HTML')),
  CONSTRAINT "MessagingAutomationRule_cooldown_check"
    CHECK ("replyCooldownHours" BETWEEN 0 AND 720),
  CONSTRAINT "MessagingAutomationRule_conditions_check"
    CHECK (jsonb_typeof("conditions") = 'array'),
  CONSTRAINT "MessagingAutomationRule_forwardRecipients_check"
    CHECK (jsonb_typeof("forwardRecipients") = 'array')
);

CREATE INDEX IF NOT EXISTS "MessagingAutomationRule_user_position_idx"
  ON public."MessagingAutomationRule" ("userId", "position");

CREATE INDEX IF NOT EXISTS "MessagingAutomationRule_enabled_user_idx"
  ON public."MessagingAutomationRule" ("userId")
  WHERE "enabled" = true;

CREATE TABLE IF NOT EXISTS public."MessagingAutomationLog" (
  "id" text PRIMARY KEY,
  "userId" text NOT NULL REFERENCES public."User" ("id") ON DELETE CASCADE,
  -- 'rule:<rule id>', 'auto-reply' or 'vacation'. Not a foreign key so the
  -- history survives when a rule is deleted.
  "ruleKey" text NOT NULL,
  "ruleName" text,
  "action" text NOT NULL,
  "mailbox" text NOT NULL DEFAULT 'inbox',
  "uidValidity" integer NOT NULL,
  "uid" integer NOT NULL,
  "messageId" text,
  "subject" text,
  "senderEmail" text,
  "targetRecipients" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "sentRecipients" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "status" text NOT NULL DEFAULT 'SENDING',
  "attempts" integer NOT NULL DEFAULT 0,
  "lastAttemptAt" timestamptz,
  "sentAt" timestamptz,
  "lastError" text,
  "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt" timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT "MessagingAutomationLog_action_check"
    CHECK ("action" IN ('REPLY', 'FORWARD')),
  CONSTRAINT "MessagingAutomationLog_mailbox_check"
    CHECK ("mailbox" IN ('inbox')),
  CONSTRAINT "MessagingAutomationLog_status_check"
    CHECK ("status" IN ('SENDING', 'SENT', 'FAILED', 'SKIPPED')),
  CONSTRAINT "MessagingAutomationLog_uid_check" CHECK ("uid" > 0),
  CONSTRAINT "MessagingAutomationLog_uidValidity_check" CHECK ("uidValidity" > 0),
  CONSTRAINT "MessagingAutomationLog_message_action_key"
    UNIQUE ("userId", "ruleKey", "action", "mailbox", "uidValidity", "uid")
);

CREATE INDEX IF NOT EXISTS "MessagingAutomationLog_user_createdAt_idx"
  ON public."MessagingAutomationLog" ("userId", "createdAt" DESC);

-- Reply cooldown lookups: has this rule answered this sender recently?
CREATE INDEX IF NOT EXISTS "MessagingAutomationLog_cooldown_idx"
  ON public."MessagingAutomationLog" ("userId", "ruleKey", "senderEmail", "sentAt")
  WHERE "action" = 'REPLY' AND "status" = 'SENT';

ALTER TABLE public."MessagingInboxSyncState"
  ADD COLUMN IF NOT EXISTS "lastInboxAutomationUid" integer;

-- Start the new cursor where the old auto-reply cursor stopped, so the switch
-- neither replays old mail nor skips mail received during the deploy.
UPDATE public."MessagingInboxSyncState"
SET "lastInboxAutomationUid" = "lastInboxAutoReplyUid"
WHERE "lastInboxAutomationUid" IS NULL
  AND "lastInboxAutoReplyUid" IS NOT NULL;

ALTER TABLE public."MessagingScheduledEmail"
  ADD COLUMN IF NOT EXISTS "attempts" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextAttemptAt" timestamptz;

CREATE INDEX IF NOT EXISTS "MessagingScheduledEmail_pending_due_idx"
  ON public."MessagingScheduledEmail" ("sendAt", "nextAttemptAt")
  WHERE "status" = 'PENDING';

-- Same defence in depth as 20261124_digital_products_rls.sql: Supabase's public
-- Data API roles get no access; invoice-app uses the owning role.
DO $$
DECLARE
  table_name text;
  role_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'MessagingAutomationRule', 'MessagingAutomationLog'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', table_name);
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', table_name, role_name);
      END IF;
    END LOOP;
  END LOOP;
END $$;

COMMIT;
