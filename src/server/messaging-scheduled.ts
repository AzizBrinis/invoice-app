import { Prisma, MessagingScheduledStatus } from "@/lib/db/prisma-server";
import { prisma } from "@/lib/db";
import {
  resolveUserId,
  sendEmailMessageForUser,
  getMessagingCredentials,
  type EmailAttachment,
  type ComposeEmailInput,
  type MessagingCredentials,
} from "@/server/messaging";

function assertLegacyWorkerFlagDisabled() {
  if (process.env.SCHEDULED_EMAIL_WORKER_ENABLED === "1") {
    const message =
      "SCHEDULED_EMAIL_WORKER_ENABLED is no longer supported. Use the /api/cron/messaging endpoint (triggered via GitHub Actions or another scheduler) instead of starting a worker inside serverless runtimes.";
    throw new Error(message);
  }
}

assertLegacyWorkerFlagDisabled();

const DISPATCH_BATCH_SIZE = 10;
// Due e-mails read per tick, so ones waiting for a retry never hide others.
const DISPATCH_SCAN_SIZE = 50;
// Retries only for failures where the SMTP server accepted nothing.
const SCHEDULED_EMAIL_MAX_RETRIES = 3;
const SCHEDULED_EMAIL_RETRY_DELAYS_MS = [2, 10, 30].map((minutes) => minutes * 60 * 1000);
// The cron invocation can run for up to five minutes.
const STALE_SENDING_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_SCHEDULED_EMAIL_HISTORY_RETENTION_DAYS = 30;
const SCHEDULED_EMAIL_MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;

let lastScheduledEmailMaintenanceAt = 0;

type JsonArray = Prisma.JsonArray;

type ScheduleEmailInput = {
  userId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html: string;
  sendAt: Date;
  attachments: EmailAttachment[];
};

export type ScheduledEmailSummary = {
  id: string;
  subject: string;
  to: string[];
  cc: string[];
  bcc: string[];
  sendAt: string;
  status: MessagingScheduledStatus;
  failureReason: string | null;
  createdAt: string;
  previewText: string;
  attachmentsCount: number;
};

export async function scheduleEmailDraft(
  input: ScheduleEmailInput,
): Promise<{ id: string; sendAt: string }> {
  if (input.to.length === 0) {
    throw new Error("Destinataire requis.");
  }
  if (input.sendAt.getTime() <= Date.now()) {
    throw new Error("L'heure d'envoi doit être dans le futur.");
  }

  const previewText = input.text.trim().slice(0, 400);

  const attachmentData = input.attachments.map((attachment) => ({
    filename: attachment.filename,
    contentType: attachment.contentType ?? null,
    size: attachment.content.byteLength,
    content: Buffer.from(attachment.content),
  }));

  const record = await prisma.$transaction(
    (tx) => tx.messagingScheduledEmail.create({
      data: {
        userId: input.userId,
        to: input.to as JsonArray,
        cc: input.cc?.length ? (input.cc as JsonArray) : undefined,
        bcc: input.bcc?.length ? (input.bcc as JsonArray) : undefined,
        subject: input.subject,
        text: input.text,
        html: input.html,
        previewText: previewText.length ? previewText : input.subject,
        sendAt: input.sendAt,
        attachments: attachmentData.length
          ? {
              create: attachmentData,
            }
          : undefined,
      },
      select: { id: true, sendAt: true },
    }),
  );

  return {
    id: record.id,
    sendAt: record.sendAt.toISOString(),
  };
}

export async function listScheduledEmails(
  userId?: string,
): Promise<ScheduledEmailSummary[]> {
  const resolvedUserId = await resolveUserId(userId);
  const records = await prisma.messagingScheduledEmail.findMany({
    where: {
      userId: resolvedUserId,
      status: {
        in: [
          MessagingScheduledStatus.PENDING,
          MessagingScheduledStatus.SENDING,
          MessagingScheduledStatus.FAILED,
          MessagingScheduledStatus.CANCELLED,
        ],
      },
    },
    orderBy: [
      { status: "asc" },
      { sendAt: "asc" },
    ],
    include: {
      attachments: {
        select: { id: true },
      },
    },
  });

  return records.map((record) => ({
    id: record.id,
    subject: record.subject,
    to: toStringArray(record.to),
    cc: toStringArray(record.cc),
    bcc: toStringArray(record.bcc),
    sendAt: record.sendAt.toISOString(),
    status: record.status,
    failureReason: record.failureReason,
    createdAt: record.createdAt.toISOString(),
    previewText: record.previewText,
    attachmentsCount: record.attachments.length,
  }));
}

export async function rescheduleScheduledEmail(options: {
  id: string;
  sendAt: Date;
  userId?: string;
}): Promise<void> {
  if (options.sendAt.getTime() <= Date.now()) {
    throw new Error("L'heure d'envoi doit être dans le futur.");
  }
  const resolvedUserId = await resolveUserId(options.userId);
  const updated = await prisma.messagingScheduledEmail.updateMany({
    where: {
      id: options.id,
      userId: resolvedUserId,
      status: {
        in: [MessagingScheduledStatus.PENDING, MessagingScheduledStatus.FAILED],
      },
    },
    data: {
      sendAt: options.sendAt,
      status: MessagingScheduledStatus.PENDING,
      failureReason: null,
    },
  });
  if (updated.count === 0) {
    throw new Error(
      "Impossible de replanifier cet e-mail. Vérifiez son statut.",
    );
  }
  // A new time from the user starts a fresh set of automatic retries.
  await prisma.$executeRaw(
    Prisma.sql`
      UPDATE public."MessagingScheduledEmail"
      SET "attempts" = 0, "nextAttemptAt" = NULL
      WHERE "id" = ${options.id} AND "userId" = ${resolvedUserId}
    `,
  );
}

export async function cancelScheduledEmail(options: {
  id: string;
  userId?: string;
}): Promise<void> {
  const resolvedUserId = await resolveUserId(options.userId);
  const updated = await prisma.messagingScheduledEmail.updateMany({
    where: {
      id: options.id,
      userId: resolvedUserId,
      status: {
        in: [
          MessagingScheduledStatus.PENDING,
          MessagingScheduledStatus.FAILED,
        ],
      },
    },
    data: {
      status: MessagingScheduledStatus.CANCELLED,
      canceledAt: new Date(),
      failureReason: null,
    },
  });
  if (updated.count === 0) {
    throw new Error("Impossible d'annuler cet e-mail planifié.");
  }
}

export async function runScheduledEmailDispatchCycle(): Promise<void> {
  // A worker may have stopped after SMTP accepted the message.
  await prisma.messagingScheduledEmail.updateMany({
    where: {
      status: MessagingScheduledStatus.SENDING,
      updatedAt: { lt: new Date(Date.now() - STALE_SENDING_TIMEOUT_MS) },
    },
    data: {
      status: MessagingScheduledStatus.FAILED,
      failureReason: "Envoi interrompu. Vérifiez le dossier Envoyés avant de replanifier.",
    },
  });
  await maintainScheduledEmailHistory();
  await dispatchDueScheduledEmails();
}

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
) {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function getScheduledEmailHistoryRetentionDays() {
  return parsePositiveInteger(
    process.env.MESSAGING_SCHEDULED_HISTORY_RETENTION_DAYS,
    DEFAULT_SCHEDULED_EMAIL_HISTORY_RETENTION_DAYS,
  );
}

async function maintainScheduledEmailHistory(now: Date = new Date()) {
  if (
    now.getTime() - lastScheduledEmailMaintenanceAt <
    SCHEDULED_EMAIL_MAINTENANCE_INTERVAL_MS
  ) {
    return;
  }

  lastScheduledEmailMaintenanceAt = now.getTime();

  try {
    const cutoff = new Date(
      now.getTime() -
        getScheduledEmailHistoryRetentionDays() * 24 * 60 * 60 * 1000,
    );

    await prisma.messagingScheduledEmail.deleteMany({
      where: {
        status: {
          in: [
            MessagingScheduledStatus.SENT,
            MessagingScheduledStatus.CANCELLED,
          ],
        },
        OR: [
          {
            sentAt: {
              lt: cutoff,
            },
          },
          {
            canceledAt: {
              lt: cutoff,
            },
          },
          {
            AND: [
              { sentAt: null },
              { canceledAt: null },
              {
                createdAt: {
                  lt: cutoff,
                },
              },
            ],
          },
        ],
      },
    });
  } catch (error) {
    console.warn(
      "Impossible d'exécuter la maintenance des e-mails planifiés",
      error,
    );
  }
}

async function dispatchDueScheduledEmails(): Promise<void> {
  const now = new Date();
  const candidates = await prisma.messagingScheduledEmail.findMany({
    where: {
      status: MessagingScheduledStatus.PENDING,
      sendAt: { lte: now },
    },
    orderBy: { sendAt: "asc" },
    take: DISPATCH_SCAN_SIZE,
    include: {
      attachments: true,
    },
  });
  const dueEmails = candidates
    .filter((email) => {
      const nextAttemptAt = readRetryState(email).nextAttemptAt;
      return !nextAttemptAt || nextAttemptAt.getTime() <= now.getTime();
    })
    .slice(0, DISPATCH_BATCH_SIZE);

  const credentialCache = new Map<string, MessagingCredentials>();

  for (const scheduled of dueEmails) {
    const locked = await prisma.messagingScheduledEmail.updateMany({
      where: {
        id: scheduled.id,
        status: MessagingScheduledStatus.PENDING,
        sendAt: { lte: now },
      },
      data: { status: MessagingScheduledStatus.SENDING },
    });
    if (locked.count === 0) {
      continue;
    }

    try {
      const cachedCredentials = await getCachedMessagingCredentials(
        scheduled.userId,
        credentialCache,
      );
      await sendEmailMessageForUser(scheduled.userId, {
        to: toStringArray(scheduled.to),
        cc: toOptionalArray(scheduled.cc),
        bcc: toOptionalArray(scheduled.bcc),
        subject: scheduled.subject,
        text: scheduled.text,
        html: scheduled.html,
        attachments:
          scheduled.attachments.length > 0
            ? scheduled.attachments.map((attachment) => ({
                filename: attachment.filename ?? "piece-jointe",
                contentType: attachment.contentType ?? undefined,
                content: Buffer.from(attachment.content),
              }))
            : undefined,
      } satisfies ComposeEmailInput, {
        credentials: cachedCredentials,
      });
    } catch (error) {
      const reason =
        error instanceof Error ? truncateMessage(error.message) : "Erreur inconnue.";
      const { attempts } = readRetryState(scheduled);
      const recipientCount =
        toStringArray(scheduled.to).length +
        toStringArray(scheduled.cc).length +
        toStringArray(scheduled.bcc).length;
      if (
        attempts < SCHEDULED_EMAIL_MAX_RETRIES &&
        recipientCount === 1 &&
        isRetryableBeforeDelivery(error)
      ) {
        const delay =
          SCHEDULED_EMAIL_RETRY_DELAYS_MS[attempts] ??
          SCHEDULED_EMAIL_RETRY_DELAYS_MS.at(-1)!;
        const nextAttemptAt = new Date(Date.now() + delay);
        await prisma.$executeRaw(
          Prisma.sql`
            UPDATE public."MessagingScheduledEmail"
            SET
              "status" = 'PENDING',
              "attempts" = "attempts" + 1,
              "nextAttemptAt" = ${nextAttemptAt},
              "failureReason" = ${truncateMessage(
                `Nouvel essai automatique (${attempts + 1}/${SCHEDULED_EMAIL_MAX_RETRIES}) : ${reason}`,
              )},
              "updatedAt" = NOW()
            WHERE "id" = ${scheduled.id} AND "status" = 'SENDING'
          `,
        );
        console.warn("E-mail planifié: nouvel essai programmé", {
          id: scheduled.id,
          nextAttemptAt: nextAttemptAt.toISOString(),
          error,
        });
        continue;
      }
      await prisma.messagingScheduledEmail.update({
        where: { id: scheduled.id },
        data: {
          status: MessagingScheduledStatus.FAILED,
          failureReason: reason,
        },
      });
      console.warn(
        "Impossible d'envoyer l'e-mail planifié:",
        error,
      );
      continue;
    }

    await prisma.messagingScheduledEmail.update({
      where: { id: scheduled.id },
      data: {
        status: MessagingScheduledStatus.SENT,
        sentAt: new Date(),
        failureReason: null,
      },
    });
  }
}

async function getCachedMessagingCredentials(
  userId: string,
  cache: Map<string, MessagingCredentials>,
) {
  const cached = cache.get(userId);
  if (cached) {
    return cached;
  }
  const credentials = await getMessagingCredentials(userId);
  cache.set(userId, credentials);
  return credentials;
}

function readRetryState(record: object): {
  attempts: number;
  nextAttemptAt: Date | null;
} {
  const raw = record as { attempts?: unknown; nextAttemptAt?: unknown };
  const attempts =
    typeof raw.attempts === "number" && Number.isFinite(raw.attempts)
      ? raw.attempts
      : 0;
  const next =
    raw.nextAttemptAt instanceof Date
      ? raw.nextAttemptAt
      : typeof raw.nextAttemptAt === "string"
        ? new Date(raw.nextAttemptAt)
        : null;
  return {
    attempts,
    nextAttemptAt: next && !Number.isNaN(next.getTime()) ? next : null,
  };
}

// nodemailer (10.x) marks every timeout ETIMEDOUT and tells them apart with
// `timeoutType`; these happen before the server could accept anything.
const PRE_DELIVERY_TIMEOUTS = new Set([
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
]);
// System errors (kept by nodemailer as `originalCode`) of a connection that
// was never established.
const UNREACHABLE_SERVER_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

// True only when the SMTP server cannot have accepted the message: it could
// not be reached, or it answered with a temporary 4xx refusal. A socket
// timeout or a connection closed during the transfer is NOT retried: the
// server may have delivered it, and a duplicate is worse than a failure the
// user can see.
function isRetryableBeforeDelivery(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current !== "object") {
      return false;
    }
    const candidate = current as {
      code?: unknown;
      originalCode?: unknown;
      timeoutType?: unknown;
      responseCode?: unknown;
      cause?: unknown;
    };
    if (
      typeof candidate.responseCode === "number" &&
      candidate.responseCode >= 400 &&
      candidate.responseCode < 500
    ) {
      return true;
    }
    if (candidate.code === "EDNS") {
      return true;
    }
    if (
      candidate.code === "ETIMEDOUT" &&
      typeof candidate.timeoutType === "string" &&
      PRE_DELIVERY_TIMEOUTS.has(candidate.timeoutType)
    ) {
      return true;
    }
    if (
      typeof candidate.originalCode === "string" &&
      UNREACHABLE_SERVER_CODES.has(candidate.originalCode)
    ) {
      return true;
    }
    if (
      typeof candidate.code === "string" ||
      typeof candidate.responseCode === "number"
    ) {
      return false;
    }
    current = candidate.cause;
  }
  return false;
}

function truncateMessage(value: string, length = 300): string {
  if (value.length <= length) {
    return value;
  }
  return `${value.slice(0, length)}…`;
}

function toStringArray(value: Prisma.JsonValue | null | undefined): string[] {
  if (!value) {
    return [];
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        typeof entry === "string" ? entry : entry != null ? String(entry) : "",
      )
      .filter((entry) => entry.length > 0);
  }
  return [];
}

function toOptionalArray(
  value: Prisma.JsonValue | null | undefined,
): string[] | undefined {
  const array = toStringArray(value);
  return array.length ? array : undefined;
}
