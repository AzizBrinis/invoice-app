import { randomUUID } from "node:crypto";
import { Prisma } from "@/lib/db/prisma-server";
import { prisma } from "@/lib/db";
import {
  automationInternals,
  fetchInboxMessageForAutomation,
  getMessagingCredentials,
  normalizeForwardingEmailAddresses,
  type InboxAutomationMessage,
  type InboxAutomationMessageJobPayload,
  type MessagingCredentials,
} from "@/server/messaging";
import { getSettings } from "@/server/settings";
import { renderVacationTemplate } from "@/lib/messaging/auto-reply";
import {
  AUTOMATION_DEFAULT_COOLDOWN_HOURS,
  AUTOMATION_DEFAULT_REPLY_SUBJECT,
  AUTOMATION_MAX_COOLDOWN_HOURS,
  AUTOMATION_MAX_FORWARD_RECIPIENTS,
  AUTOMATION_MAX_RULES,
  buildAutomationReplySubject,
  buildAutomationTemplateValues,
  planAutomationActions,
  renderAutomationTemplate,
  sanitizeAutomationConditions,
  type AutomationCondition,
  type AutomationMatchMode,
  type AutomationMessageFacts,
  type AutomationReplyFormat,
  type AutomationRule,
} from "@/lib/messaging/automation-rules";

// Read at call time (not destructured at load) so importing this module never
// depends on the shape of the messaging module, e.g. under partial test mocks.
const internals = () => automationInternals;

// Automations only act on recent mail. Guards against a cursor left behind by
// a long outage or an automation re-enabled after weeks: nobody wants an
// automatic "we received your e-mail" for a message from last month.
const AUTOMATION_MAX_MESSAGE_AGE_MS = 3 * 24 * 60 * 60 * 1000;
// A claim still "SENDING" after this long belongs to a run that died.
const AUTOMATION_STALE_SENDING_MS = 30 * 60 * 1000;
const AUTOMATION_MAX_LOG_ATTEMPTS = 5;
const AUTOMATION_NAME_MAX_LENGTH = 120;
const AUTOMATION_SUBJECT_MAX_LENGTH = 250;
const AUTOMATION_BODY_MAX_LENGTH = 50_000;

export type AutomationLogAction = "REPLY" | "FORWARD";
export type AutomationLogStatus = "SENDING" | "SENT" | "FAILED" | "SKIPPED";

export type AutomationActivityEntry = {
  id: string;
  ruleKey: string;
  ruleName: string | null;
  action: AutomationLogAction;
  status: AutomationLogStatus;
  subject: string | null;
  senderEmail: string | null;
  recipients: string[];
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
};

export type AutomationRuleInput = {
  name: string;
  enabled: boolean;
  matchMode: AutomationMatchMode;
  conditions: AutomationCondition[];
  replyEnabled: boolean;
  replySavedResponseId: string | null;
  replySubject: string;
  replyBody: string;
  replyFormat: AutomationReplyFormat;
  replyCooldownHours: number;
  forwardEnabled: boolean;
  forwardRecipients: string[];
  stopProcessing: boolean;
};

type AutomationRuleRow = {
  id: string;
  name: string;
  enabled: boolean;
  position: number | bigint | string;
  matchMode: string;
  conditions: unknown;
  replyEnabled: boolean;
  replySavedResponseId: string | null;
  replySubject: string;
  replyBody: string;
  replyFormat: string;
  replyCooldownHours: number | bigint | string;
  forwardEnabled: boolean;
  forwardRecipients: unknown;
  stopProcessing: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
};

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function readJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function readStringArray(value: unknown): string[] {
  return readJsonArray(value)
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

function serializeRule(row: AutomationRuleRow): AutomationRule {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    position: internals().normalizeAttemptCount(row.position),
    matchMode: row.matchMode === "any" ? "any" : "all",
    conditions: sanitizeAutomationConditions(readJsonArray(row.conditions)),
    replyEnabled: row.replyEnabled,
    replySavedResponseId: row.replySavedResponseId,
    replySubject: row.replySubject ?? "",
    replyBody: row.replyBody ?? "",
    replyFormat: row.replyFormat === "HTML" ? "HTML" : "PLAINTEXT",
    replyCooldownHours: internals().normalizeAttemptCount(row.replyCooldownHours),
    forwardEnabled: row.forwardEnabled,
    forwardRecipients: readStringArray(row.forwardRecipients),
    stopProcessing: row.stopProcessing,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export async function listAutomationRules(
  userId: string,
  options?: { enabledOnly?: boolean },
): Promise<AutomationRule[]> {
  const rows = await prisma.$queryRaw<AutomationRuleRow[]>(
    options?.enabledOnly
      ? Prisma.sql`
          SELECT * FROM public."MessagingAutomationRule"
          WHERE "userId" = ${userId} AND "enabled" = true
          ORDER BY "position" ASC, "createdAt" ASC
        `
      : Prisma.sql`
          SELECT * FROM public."MessagingAutomationRule"
          WHERE "userId" = ${userId}
          ORDER BY "position" ASC, "createdAt" ASC
        `,
  );
  return rows.map(serializeRule);
}

// Normalizes and validates what the settings form sent. Throws a French
// message the form can show as is.
export async function normalizeAutomationRuleInput(
  input: AutomationRuleInput,
  options: { savedResponseOwnerIds: string[] },
): Promise<AutomationRuleInput> {
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!name.length) {
    throw new Error("Donnez un nom à cette automatisation.");
  }
  const conditions = sanitizeAutomationConditions(input.conditions);
  const forwardRecipients = input.forwardEnabled
    ? normalizeForwardingEmailAddresses(input.forwardRecipients)
    : [];
  if (input.forwardEnabled && !forwardRecipients.length) {
    throw new Error("Ajoutez au moins une adresse pour le transfert.");
  }
  if (forwardRecipients.length > AUTOMATION_MAX_FORWARD_RECIPIENTS) {
    throw new Error(
      `Le transfert accepte ${AUTOMATION_MAX_FORWARD_RECIPIENTS} adresses maximum par automatisation.`,
    );
  }

  let replySavedResponseId = input.replyEnabled
    ? input.replySavedResponseId?.trim() || null
    : null;
  const replyBody = input.replyBody.trim().slice(0, AUTOMATION_BODY_MAX_LENGTH);
  if (replySavedResponseId) {
    const owned = await prisma.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`
        SELECT "id" FROM public."MessagingSavedResponse"
        WHERE "id" = ${replySavedResponseId}
          AND "userId" IN (${Prisma.join(options.savedResponseOwnerIds)})
        LIMIT 1
      `,
    );
    if (!owned.length) {
      replySavedResponseId = null;
      if (!replyBody.length) {
        throw new Error("La réponse enregistrée choisie est introuvable.");
      }
    }
  }
  if (input.replyEnabled && !replySavedResponseId && !replyBody.length) {
    throw new Error(
      "Choisissez une réponse enregistrée ou écrivez le message de réponse.",
    );
  }
  if (!input.replyEnabled && !input.forwardEnabled) {
    throw new Error(
      "Activez au moins une action : répondre ou transférer.",
    );
  }

  const cooldown = Number.isFinite(input.replyCooldownHours)
    ? Math.round(input.replyCooldownHours)
    : AUTOMATION_DEFAULT_COOLDOWN_HOURS;

  return {
    name: name.slice(0, AUTOMATION_NAME_MAX_LENGTH),
    enabled: input.enabled,
    matchMode: input.matchMode === "any" ? "any" : "all",
    conditions,
    replyEnabled: input.replyEnabled,
    replySavedResponseId,
    replySubject:
      input.replySubject.replace(/\s+/g, " ").trim().slice(0, AUTOMATION_SUBJECT_MAX_LENGTH) ||
      AUTOMATION_DEFAULT_REPLY_SUBJECT,
    replyBody,
    replyFormat: input.replyFormat === "HTML" ? "HTML" : "PLAINTEXT",
    replyCooldownHours: Math.min(
      AUTOMATION_MAX_COOLDOWN_HOURS,
      Math.max(0, cooldown),
    ),
    forwardEnabled: input.forwardEnabled,
    forwardRecipients,
    stopProcessing: input.stopProcessing,
  };
}

export async function createAutomationRule(
  userId: string,
  input: AutomationRuleInput,
): Promise<AutomationRule> {
  const countRows = await prisma.$queryRaw<
    Array<{ count: number | string; maxPosition: number | string | null }>
  >(
    Prisma.sql`
      SELECT COUNT(*)::int AS "count", MAX("position") AS "maxPosition"
      FROM public."MessagingAutomationRule"
      WHERE "userId" = ${userId}
    `,
  );
  const count = internals().normalizeAttemptCount(countRows[0]?.count ?? 0);
  if (count >= AUTOMATION_MAX_RULES) {
    throw new Error(
      `Vous avez atteint la limite de ${AUTOMATION_MAX_RULES} automatisations.`,
    );
  }
  const maxPosition = countRows[0]?.maxPosition;
  const position =
    maxPosition === null || maxPosition === undefined
      ? 0
      : internals().normalizeAttemptCount(maxPosition) + 1;
  const rows = await prisma.$queryRaw<AutomationRuleRow[]>(
    Prisma.sql`
      INSERT INTO public."MessagingAutomationRule" (
        "id", "userId", "name", "enabled", "position", "matchMode",
        "conditions", "replyEnabled", "replySavedResponseId", "replySubject",
        "replyBody", "replyFormat", "replyCooldownHours", "forwardEnabled",
        "forwardRecipients", "stopProcessing", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()}, ${userId}, ${input.name}, ${input.enabled}, ${position},
        ${input.matchMode}, ${JSON.stringify(input.conditions)}::text::jsonb,
        ${input.replyEnabled}, ${input.replySavedResponseId}, ${input.replySubject},
        ${input.replyBody}, ${input.replyFormat}, ${input.replyCooldownHours},
        ${input.forwardEnabled}, ${JSON.stringify(input.forwardRecipients)}::text::jsonb,
        ${input.stopProcessing}, NOW(), NOW()
      )
      RETURNING *
    `,
  );
  const row = rows[0];
  if (!row) {
    throw new Error("Impossible d'enregistrer l'automatisation.");
  }
  return serializeRule(row);
}

export async function updateAutomationRule(
  userId: string,
  id: string,
  input: AutomationRuleInput,
): Promise<AutomationRule> {
  const rows = await prisma.$queryRaw<AutomationRuleRow[]>(
    Prisma.sql`
      UPDATE public."MessagingAutomationRule"
      SET
        "name" = ${input.name},
        "enabled" = ${input.enabled},
        "matchMode" = ${input.matchMode},
        "conditions" = ${JSON.stringify(input.conditions)}::text::jsonb,
        "replyEnabled" = ${input.replyEnabled},
        "replySavedResponseId" = ${input.replySavedResponseId},
        "replySubject" = ${input.replySubject},
        "replyBody" = ${input.replyBody},
        "replyFormat" = ${input.replyFormat},
        "replyCooldownHours" = ${input.replyCooldownHours},
        "forwardEnabled" = ${input.forwardEnabled},
        "forwardRecipients" = ${JSON.stringify(input.forwardRecipients)}::text::jsonb,
        "stopProcessing" = ${input.stopProcessing},
        "updatedAt" = NOW()
      WHERE "id" = ${id} AND "userId" = ${userId}
      RETURNING *
    `,
  );
  const row = rows[0];
  if (!row) {
    throw new Error("Automatisation introuvable.");
  }
  return serializeRule(row);
}

export async function setAutomationRuleEnabled(
  userId: string,
  id: string,
  enabled: boolean,
): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      UPDATE public."MessagingAutomationRule"
      SET "enabled" = ${enabled}, "updatedAt" = NOW()
      WHERE "id" = ${id} AND "userId" = ${userId}
      RETURNING "id"
    `,
  );
  if (!rows.length) {
    throw new Error("Automatisation introuvable.");
  }
}

export async function deleteAutomationRule(
  userId: string,
  id: string,
): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      DELETE FROM public."MessagingAutomationRule"
      WHERE "id" = ${id} AND "userId" = ${userId}
      RETURNING "id"
    `,
  );
  if (!rows.length) {
    throw new Error("Automatisation introuvable.");
  }
}

export async function moveAutomationRule(
  userId: string,
  id: string,
  direction: "up" | "down",
): Promise<void> {
  const rules = await listAutomationRules(userId);
  const index = rules.findIndex((rule) => rule.id === id);
  if (index < 0) {
    throw new Error("Automatisation introuvable.");
  }
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= rules.length) {
    return;
  }
  const reordered = [...rules];
  const [moved] = reordered.splice(index, 1);
  reordered.splice(target, 0, moved!);
  // Rewrite every position: older rows may share a position value.
  for (const [position, rule] of reordered.entries()) {
    if (rule.position === position) continue;
    await prisma.$executeRaw(
      Prisma.sql`
        UPDATE public."MessagingAutomationRule"
        SET "position" = ${position}, "updatedAt" = NOW()
        WHERE "id" = ${rule.id} AND "userId" = ${userId}
      `,
    );
  }
}

export async function listAutomationActivity(
  userId: string,
  limit = 30,
): Promise<AutomationActivityEntry[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      ruleKey: string;
      ruleName: string | null;
      action: string;
      status: string;
      subject: string | null;
      senderEmail: string | null;
      targetRecipients: unknown;
      attempts: number | bigint | string;
      lastError: string | null;
      createdAt: Date | string;
      sentAt: Date | string | null;
    }>
  >(
    Prisma.sql`
      SELECT "id", "ruleKey", "ruleName", "action", "status", "subject",
        "senderEmail", "targetRecipients", "attempts", "lastError",
        "createdAt", "sentAt"
      FROM public."MessagingAutomationLog"
      WHERE "userId" = ${userId}
      ORDER BY "createdAt" DESC
      LIMIT ${Math.max(1, Math.min(100, limit))}
    `,
  );
  return rows.map((row) => ({
    id: row.id,
    ruleKey: row.ruleKey,
    ruleName: row.ruleName,
    action: row.action === "FORWARD" ? "FORWARD" : "REPLY",
    status: (["SENDING", "SENT", "FAILED", "SKIPPED"].includes(row.status)
      ? row.status
      : "FAILED") as AutomationLogStatus,
    subject: row.subject,
    senderEmail: row.senderEmail,
    recipients: readStringArray(row.targetRecipients),
    attempts: internals().normalizeAttemptCount(row.attempts),
    lastError: row.lastError,
    createdAt: toIso(row.createdAt),
    sentAt: row.sentAt ? toIso(row.sentAt) : null,
  }));
}

// True when an automatic reply would be sent right now (rules or the global
// auto-reply/vacation). Used to restart the inbox cursor when one is switched
// on after a quiet period.
export async function hasActiveReplyAutomation(userId: string): Promise<boolean> {
  const credentials = await getMessagingCredentials(userId);
  if (internals().isAutoReplyFeatureEnabled(credentials) || credentials.vacation.enabled) {
    return true;
  }
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      SELECT "id" FROM public."MessagingAutomationRule"
      WHERE "userId" = ${userId} AND "enabled" = true
      LIMIT 1
    `,
  );
  return rows.length > 0;
}

// --- Per-message execution -------------------------------------------------

type AutomationLogClaim = {
  id: string;
  attempts: number;
  sentRecipients: string[];
};

type ClaimRow = {
  id: string;
  attempts: number | bigint | string;
  sentRecipients: unknown;
};

async function claimAutomationLog(params: {
  userId: string;
  ruleKey: string;
  ruleName: string | null;
  action: AutomationLogAction;
  uidValidity: number;
  uid: number;
  messageId: string | null;
  subject: string | null;
  senderEmail: string | null;
  targetRecipients: string[];
}): Promise<AutomationLogClaim | null> {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - AUTOMATION_STALE_SENDING_MS);
  const inserted = await prisma.$queryRaw<ClaimRow[]>(
    Prisma.sql`
      INSERT INTO public."MessagingAutomationLog" (
        "id", "userId", "ruleKey", "ruleName", "action", "mailbox",
        "uidValidity", "uid", "messageId", "subject", "senderEmail",
        "targetRecipients", "status", "attempts", "lastAttemptAt",
        "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()}, ${params.userId}, ${params.ruleKey}, ${params.ruleName},
        ${params.action}, 'inbox', ${params.uidValidity}, ${params.uid},
        ${params.messageId}, ${params.subject}, ${params.senderEmail},
        ${JSON.stringify(params.targetRecipients)}::text::jsonb, 'SENDING', 1,
        ${now}, ${now}, ${now}
      )
      ON CONFLICT ("userId", "ruleKey", "action", "mailbox", "uidValidity", "uid")
        DO NOTHING
      RETURNING "id", "attempts", "sentRecipients"
    `,
  );
  const row =
    inserted[0] ??
    (
      await prisma.$queryRaw<ClaimRow[]>(
        Prisma.sql`
          UPDATE public."MessagingAutomationLog"
          SET
            "status" = 'SENDING',
            "attempts" = "attempts" + 1,
            "lastAttemptAt" = ${now},
            "lastError" = NULL,
            "updatedAt" = ${now}
          WHERE
            "userId" = ${params.userId}
            AND "ruleKey" = ${params.ruleKey}
            AND "action" = ${params.action}
            AND "mailbox" = 'inbox'
            AND "uidValidity" = ${params.uidValidity}
            AND "uid" = ${params.uid}
            AND "attempts" < ${AUTOMATION_MAX_LOG_ATTEMPTS}
            AND (
              "status" = 'FAILED'
              OR ("status" = 'SENDING' AND "lastAttemptAt" <= ${staleCutoff})
            )
          RETURNING "id", "attempts", "sentRecipients"
        `,
      )
    )[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    attempts: internals().normalizeAttemptCount(row.attempts),
    sentRecipients: readStringArray(row.sentRecipients),
  };
}

async function markAutomationLog(
  logId: string,
  status: Exclude<AutomationLogStatus, "SENDING">,
  details?: { error?: unknown; reason?: string; sentRecipients?: string[] },
) {
  const lastError =
    details?.reason ??
    (details?.error !== undefined ? internals().truncateLogError(details.error) : null);
  await prisma.$executeRaw(
    Prisma.sql`
      UPDATE public."MessagingAutomationLog"
      SET
        "status" = ${status},
        "lastError" = ${lastError},
        "sentAt" = CASE WHEN ${status}::text = 'SENT' THEN NOW() ELSE "sentAt" END,
        "sentRecipients" = COALESCE(
          ${details?.sentRecipients ? JSON.stringify(details.sentRecipients) : null}::text::jsonb,
          "sentRecipients"
        ),
        "updatedAt" = NOW()
      WHERE "id" = ${logId}
    `,
  );
}

async function updateAutomationSentRecipients(logId: string, recipients: string[]) {
  await prisma.$executeRaw(
    Prisma.sql`
      UPDATE public."MessagingAutomationLog"
      SET "sentRecipients" = ${JSON.stringify(recipients)}::text::jsonb, "updatedAt" = NOW()
      WHERE "id" = ${logId}
    `,
  );
}

async function wasRepliedWithinCooldown(params: {
  userId: string;
  ruleKey: string;
  senderEmail: string;
  cooldownHours: number;
  excludeLogId: string;
}): Promise<boolean> {
  if (params.cooldownHours <= 0) {
    return false;
  }
  const since = new Date(Date.now() - params.cooldownHours * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
      SELECT "id" FROM public."MessagingAutomationLog"
      WHERE "userId" = ${params.userId}
        AND "ruleKey" = ${params.ruleKey}
        AND "action" = 'REPLY'
        AND "status" = 'SENT'
        AND "senderEmail" = ${params.senderEmail}
        AND "sentAt" >= ${since}
        AND "id" <> ${params.excludeLogId}
      LIMIT 1
    `,
  );
  return rows.length > 0;
}

function buildMessageFacts(message: InboxAutomationMessage): AutomationMessageFacts {
  const parsed = message.metadata.parsed;
  const from = parsed.from?.value?.[0];
  const toEntries = [
    ...(Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : []),
    ...(Array.isArray(parsed.cc) ? parsed.cc : parsed.cc ? [parsed.cc] : []),
  ];
  const to = toEntries
    .flatMap((entry) => entry.value ?? [])
    .flatMap((entry) => [entry.address ?? "", entry.name ?? ""])
    .filter((entry) => entry.length > 0);
  const bodyText =
    parsed.text?.trim() ||
    (typeof parsed.html === "string" ? internals().htmlToPlainText(parsed.html) : "") ||
    "";
  return {
    fromAddress:
      message.metadata.fromAddress?.toLowerCase() ??
      from?.address?.toLowerCase() ??
      null,
    fromName: from?.name?.trim() || null,
    to,
    subject: message.metadata.subject ?? "",
    // Plenty for keyword rules, bounded for very large newsletters.
    bodyText: bodyText.slice(0, 20_000),
  };
}

async function loadCompanyPlaceholders(userId: string) {
  try {
    const settings = await getSettings(userId);
    return {
      name: settings.companyName ?? null,
      email: settings.email ?? null,
      phone: settings.phone ?? null,
      address: settings.address ?? null,
    };
  } catch (error) {
    console.warn("[messaging-automation] paramètres société indisponibles", {
      userId,
      error,
    });
    return null;
  }
}

async function loadSavedResponseContent(
  id: string,
): Promise<{ content: string; format: AutomationReplyFormat } | null> {
  const rows = await prisma.$queryRaw<Array<{ content: string; format: string }>>(
    Prisma.sql`
      SELECT "content", "format" FROM public."MessagingSavedResponse"
      WHERE "id" = ${id}
      LIMIT 1
    `,
  );
  const row = rows[0];
  if (!row) return null;
  return { content: row.content, format: row.format === "HTML" ? "HTML" : "PLAINTEXT" };
}

type AutomationContext = {
  userId: string;
  payload: InboxAutomationMessageJobPayload;
  credentials: MessagingCredentials;
  message: InboxAutomationMessage;
  facts: AutomationMessageFacts;
  replyTarget: string;
  replyTargetNormalized: string;
};

async function executeRuleReply(
  context: AutomationContext,
  rule: AutomationRule,
  templateValues: Record<string, string>,
) {
  const smtp = context.credentials.smtp!;
  const ruleKey = `rule:${rule.id}`;
  const claim = await claimAutomationLog({
    userId: context.userId,
    ruleKey,
    ruleName: rule.name,
    action: "REPLY",
    uidValidity: context.payload.uidValidity,
    uid: context.payload.uid,
    messageId: context.message.metadata.messageId,
    subject: context.message.metadata.subject,
    senderEmail: context.replyTargetNormalized,
    targetRecipients: [context.replyTargetNormalized],
  });
  if (!claim) return;

  try {
    if (
      await wasRepliedWithinCooldown({
        userId: context.userId,
        ruleKey,
        senderEmail: context.replyTargetNormalized,
        cooldownHours: rule.replyCooldownHours,
        excludeLogId: claim.id,
      })
    ) {
      await markAutomationLog(claim.id, "SKIPPED", {
        reason: `Déjà répondu à cet expéditeur dans les ${rule.replyCooldownHours} h.`,
      });
      return;
    }

    let content = rule.replyBody;
    let format: AutomationReplyFormat = rule.replyFormat;
    if (rule.replySavedResponseId) {
      const saved = await loadSavedResponseContent(rule.replySavedResponseId);
      if (saved) {
        content = saved.content;
        format = saved.format;
      }
    }
    if (!content.trim().length) {
      await markAutomationLog(claim.id, "SKIPPED", {
        reason: "Message de réponse vide (réponse enregistrée supprimée ?).",
      });
      return;
    }

    const rendered = renderAutomationTemplate(content, templateValues);
    await internals().sendAutomatedReplyEmail({
      transporter: internals().createSmtpTransport(smtp),
      smtp,
      imap: context.credentials.imap,
      senderName: context.credentials.senderName,
      senderLogoUrl: context.credentials.senderLogoUrl,
      to: context.replyTarget,
      subject: buildAutomationReplySubject(rule.replySubject, templateValues),
      body: format === "HTML" ? internals().htmlToPlainText(rendered) : rendered,
      bodyHtml: format === "HTML" ? rendered : null,
      inReplyTo: context.message.metadata.messageId,
      userId: context.userId,
    });
    await markAutomationLog(claim.id, "SENT", {
      sentRecipients: [context.replyTargetNormalized],
    });
  } catch (error) {
    await markAutomationLog(claim.id, "FAILED", { error });
    throw error;
  }
}

async function executeGlobalReply(context: AutomationContext, now: Date) {
  const { credentials } = context;
  const smtp = credentials.smtp!;
  const vacationActive = internals().isVacationModeActive(credentials.vacation, now);
  const replyType = vacationActive ? "VACATION" : "STANDARD";
  const ruleKey = vacationActive ? "vacation" : "auto-reply";
  const claim = await claimAutomationLog({
    userId: context.userId,
    ruleKey,
    ruleName: vacationActive ? "Mode vacances" : "Réponse automatique",
    action: "REPLY",
    uidValidity: context.payload.uidValidity,
    uid: context.payload.uid,
    messageId: context.message.metadata.messageId,
    subject: context.message.metadata.subject,
    senderEmail: context.replyTargetNormalized,
    targetRecipients: [context.replyTargetNormalized],
  });
  if (!claim) return;

  try {
    // Same rule as before: one answer of a given type per sender per 24 h.
    const cutoff = new Date(Date.now() - internals().AUTO_REPLY_COOLDOWN_MS);
    const recent = await prisma.messagingAutoReplyLog.findFirst({
      where: {
        userId: context.userId,
        senderEmail: context.replyTargetNormalized,
        replyType,
        sentAt: { gte: cutoff },
      },
      select: { id: true },
    });
    if (recent) {
      await markAutomationLog(claim.id, "SKIPPED", {
        reason: "Déjà répondu à cet expéditeur dans les 24 h.",
      });
      return;
    }

    const payload = vacationActive
      ? {
          subject: credentials.vacation.subject,
          body: renderVacationTemplate(credentials.vacation.message, {
            returnDate: internals().formatVacationReturnDate(credentials.vacation.endDate),
            backupEmail:
              credentials.vacation.backupEmail ??
              credentials.fromEmail ??
              smtp.fromEmail ??
              smtp.user,
            defaultReturnText: "bientôt",
            defaultBackupText: "notre équipe support",
          }),
        }
      : { subject: credentials.autoReply.subject, body: credentials.autoReply.body };

    if (!payload.body.trim().length) {
      await markAutomationLog(claim.id, "SKIPPED", { reason: "Message vide." });
      return;
    }

    await internals().sendAutomatedReplyEmail({
      transporter: internals().createSmtpTransport(smtp),
      smtp,
      imap: credentials.imap,
      senderName: credentials.senderName,
      senderLogoUrl: credentials.senderLogoUrl,
      to: context.replyTarget,
      subject: payload.subject,
      body: payload.body,
      inReplyTo: context.message.metadata.messageId,
      userId: context.userId,
    });
    await prisma.messagingAutoReplyLog.create({
      data: {
        userId: context.userId,
        senderEmail: context.replyTargetNormalized,
        replyType,
        originalMessageId: context.message.metadata.messageId,
        originalUid: context.payload.uid,
      },
    });
    await markAutomationLog(claim.id, "SENT", {
      sentRecipients: [context.replyTargetNormalized],
    });
  } catch (error) {
    await markAutomationLog(claim.id, "FAILED", { error });
    throw error;
  }
}

async function executeRuleForward(
  context: AutomationContext,
  rule: AutomationRule,
  recipients: string[],
) {
  const claim = await claimAutomationLog({
    userId: context.userId,
    ruleKey: `rule:${rule.id}`,
    ruleName: rule.name,
    action: "FORWARD",
    uidValidity: context.payload.uidValidity,
    uid: context.payload.uid,
    messageId: context.message.metadata.messageId,
    subject: context.message.metadata.subject,
    senderEmail: context.facts.fromAddress,
    targetRecipients: recipients,
  });
  if (!claim) return;

  const sentRecipients = new Set(claim.sentRecipients);
  try {
    await internals().sendAutoForwardedMessage({
      userId: context.userId,
      uid: context.payload.uid,
      uidValidity: context.payload.uidValidity,
      credentials: context.credentials,
      metadata: context.message.metadata,
      rawSource: context.message.rawSource,
      targetRecipients: recipients,
      sentRecipients,
      onRecipientSent: (sent) => updateAutomationSentRecipients(claim.id, sent),
      introText: `Message transféré automatiquement (automatisation « ${rule.name} »).`,
    });
    await markAutomationLog(claim.id, "SENT", {
      sentRecipients: Array.from(sentRecipients),
    });
  } catch (error) {
    await markAutomationLog(claim.id, "FAILED", {
      error,
      sentRecipients: Array.from(sentRecipients),
    });
    throw error;
  }
}

export type InboxMessageAutomationResult =
  | { status: "skipped"; reason: string }
  | { status: "done"; matchedRuleIds: string[]; reply: string | null; forwards: number };

// Handler of one INBOX_AUTOMATION_MESSAGE_JOB_TYPE job. Every action claims
// its own log row first, so a retried job never sends an action twice and
// only redoes what failed. Throws when any action failed, to let the job
// queue retry with backoff.
export async function processInboxMessageAutomation(
  payload: InboxAutomationMessageJobPayload,
  now: Date = new Date(),
): Promise<InboxMessageAutomationResult> {
  const credentials = await getMessagingCredentials(payload.userId);
  if (!credentials.imap || !credentials.smtp) {
    return { status: "skipped", reason: "messaging-not-configured" };
  }
  const rules = await listAutomationRules(payload.userId, { enabledOnly: true });
  const globalReplyActive = internals().isAutoReplyFeatureEnabled(credentials, now);
  if (!rules.length && !globalReplyActive) {
    return { status: "skipped", reason: "no-active-automation" };
  }

  const message = await fetchInboxMessageForAutomation({
    credentials,
    uidValidity: payload.uidValidity,
    uid: payload.uid,
  });
  if (!message) {
    return { status: "skipped", reason: "message-unavailable" };
  }
  if (
    message.receivedAt &&
    now.getTime() - message.receivedAt.getTime() > AUTOMATION_MAX_MESSAGE_AGE_MS
  ) {
    return { status: "skipped", reason: "message-too-old" };
  }
  if (internals().hasAutoForwardLoopHeader(message.metadata.parsed)) {
    return { status: "skipped", reason: "auto-forwarded-message" };
  }

  const facts = buildMessageFacts(message);
  const plan = planAutomationActions(rules, facts);
  const smtp = credentials.smtp;
  const ownAddress = internals().normalizeEmailAddress(
    smtp.fromEmail ?? smtp.user ?? credentials.fromEmail,
  );
  const replyTarget =
    message.metadata.replyToAddress ?? message.metadata.fromAddress ?? "";
  const replyTargetNormalized = internals().normalizeEmailAddress(replyTarget);
  const canReply =
    Boolean(replyTargetNormalized) &&
    replyTargetNormalized !== ownAddress &&
    !internals().shouldSkipAutoResponse(message.metadata.parsed, replyTarget);

  const context: AutomationContext = {
    userId: payload.userId,
    payload,
    credentials,
    message,
    facts,
    replyTarget,
    replyTargetNormalized: replyTargetNormalized ?? "",
  };
  const errors: unknown[] = [];
  let reply: string | null = null;

  if (canReply) {
    try {
      if (plan.replyRule) {
        reply = `rule:${plan.replyRule.id}`;
        const templateValues = buildAutomationTemplateValues({
          facts,
          receivedAt: message.receivedAt,
          company: await loadCompanyPlaceholders(payload.userId),
        });
        await executeRuleReply(context, plan.replyRule, templateValues);
      } else if (globalReplyActive) {
        reply = "global";
        await executeGlobalReply(context, now);
      }
    } catch (error) {
      errors.push(error);
    }
  }

  // The global auto-forward already sends to its own list (separate job):
  // never send the same message twice to one address.
  const excluded = new Set<string>(
    credentials.autoForward.enabled ? credentials.autoForward.recipients : [],
  );
  if (ownAddress) excluded.add(ownAddress);
  let forwards = 0;
  for (const forward of plan.forwards) {
    const recipients = forward.recipients.filter((entry) => !excluded.has(entry));
    if (!recipients.length) continue;
    recipients.forEach((entry) => excluded.add(entry));
    forwards += 1;
    try {
      await executeRuleForward(context, forward.rule, recipients);
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length) {
    const message = errors
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .join(" | ");
    throw new Error(`Automatisation incomplète: ${message}`);
  }
  return { status: "done", matchedRuleIds: plan.matchedRuleIds, reply, forwards };
}

export const __testables = {
  buildMessageFacts,
};
