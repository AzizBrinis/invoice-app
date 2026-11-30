-- Payment hold of automatic digital-order deliveries: when invoice-app first
-- saw the order as paid (codes go out 60 s later, after a fresh payment check).
-- Additive and idempotent; safe to re-run. Apply BEFORE deploying the app.
-- Requires 20261113_digital_order_fulfilment.sql.
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f scripts/sql/20261130_digital_order_payment_hold.sql

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "DigitalOrderFulfilment"
  ADD COLUMN IF NOT EXISTS "paymentHoldStartedAt" timestamptz;

COMMIT;
