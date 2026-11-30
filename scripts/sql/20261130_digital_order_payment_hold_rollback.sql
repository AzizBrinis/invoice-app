-- Rollback for 20261130_digital_order_payment_hold.sql (deploy the previous app first).

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "DigitalOrderFulfilment"
  DROP COLUMN IF EXISTS "paymentHoldStartedAt";

COMMIT;
