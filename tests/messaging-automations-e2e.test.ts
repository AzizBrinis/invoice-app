import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { simpleParser } from "mailparser";
import type {
  InboxAutomationSweepResult,
  MailboxListItem,
  MessagingCredentials,
} from "@/server/messaging";

// End-to-end run of the inbox automations and scheduled e-mails against a real
// PostgreSQL database (with scripts/sql/20261203_messaging_automations.sql
// applied) and a local Mailpit SMTP server. Only the IMAP side is faked.
//
//   TEST_DATABASE_URL=postgresql://…local… TEST_MAILPIT_URL=http://127.0.0.1:8025 \
//     npx vitest run tests/messaging-automations-e2e.test.ts
const MAILPIT_URL = process.env.TEST_MAILPIT_URL?.replace(/\/$/, "");
const MAILPIT_SMTP_PORT = Number(process.env.TEST_MAILPIT_SMTP_PORT ?? 1025);
const describeE2E =
  process.env.TEST_DATABASE_URL && MAILPIT_URL ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const OWN = `contact-${RUN}@automation-e2e.test`;

type InboxFixture = { uid: number; raw: string; receivedAt: Date };

const fake = vi.hoisted(() => ({
  smtpPort: 1025,
  inbox: [] as Array<{ uid: number; raw: string; receivedAt: Date }>,
  autoReplyEnabled: false,
}));

vi.mock("@/server/messaging", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/messaging")>();
  const credentials = (): MessagingCredentials => ({
    fromEmail: OWN,
    senderName: "Techno Smart E2E",
    senderLogoUrl: null,
    imap: { host: "imap.invalid", port: 993, secure: true, user: OWN, password: "x" },
    smtp: {
      host: "127.0.0.1",
      port: fake.smtpPort,
      secure: false,
      user: OWN,
      password: "any",
      fromEmail: OWN,
    },
    spamFilterEnabled: false,
    trackingEnabled: false,
    autoForward: { enabled: false, recipients: [] },
    autoReply: {
      enabled: fake.autoReplyEnabled,
      subject: "Bien reçu",
      body: "Merci, nous revenons vers vous rapidement.",
    },
    vacation: {
      enabled: false,
      subject: "",
      message: "",
      startDate: null,
      endDate: null,
      backupEmail: null,
    },
  });
  return {
    ...actual,
    getMessagingCredentials: vi.fn(async () => credentials()),
    // Stand-in for the IMAP sweep: hands the inbox to the real queueing code.
    runInboxAutomationSweepForUser: vi.fn(
      async (userId: string): Promise<InboxAutomationSweepResult> => {
        const messages: MailboxListItem[] = fake.inbox.map((entry) => ({
          uid: entry.uid,
          messageId: null,
          subject: "",
          from: null,
          to: [],
          date: entry.receivedAt.toISOString(),
          seen: false,
          hasAttachments: false,
          tracking: null,
        }));
        const automation = await actual.__testables.processInboxAutomationQueueing({
          userId,
          messages,
          uidValidity: 7,
          nextUid: Math.max(...fake.inbox.map((entry) => entry.uid)) + 1,
          lastSeenUid: 100,
          active: true,
          bootstrapMode: "skip",
        });
        return { scanned: messages.length, forward: null, automation };
      },
    ),
    fetchInboxMessageForAutomation: vi.fn(
      async ({ uid }: { uid: number }) => {
        const entry = fake.inbox.find((item) => item.uid === uid);
        if (!entry) return null;
        const parsed = await simpleParser(entry.raw);
        return {
          metadata: {
            uid,
            messageId: parsed.messageId ?? null,
            subject: parsed.subject ?? "",
            fromAddress: parsed.from?.value?.[0]?.address ?? null,
            replyToAddress: parsed.replyTo?.value?.[0]?.address ?? null,
            parsed,
          },
          rawSource: Buffer.from(entry.raw),
          receivedAt: entry.receivedAt,
        };
      },
    ),
  };
});

type MailpitSummary = {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
  From: { Address: string };
};

async function mailpitMessagesTo(address: string): Promise<MailpitSummary[]> {
  const response = await fetch(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}&limit=50`,
  );
  const body = (await response.json()) as { messages: MailpitSummary[] };
  return body.messages ?? [];
}

async function mailpitMessage(id: string) {
  const response = await fetch(`${MAILPIT_URL}/api/v1/message/${id}`);
  return (await response.json()) as { Text: string; HTML: string; Subject: string };
}

async function mailpitHeaders(id: string) {
  const response = await fetch(`${MAILPIT_URL}/api/v1/message/${id}/headers`);
  return (await response.json()) as Record<string, string[]>;
}

function rawMail(options: {
  from: string;
  fromName: string;
  subject: string;
  body: string;
  messageId: string;
}) {
  return [
    `From: "${options.fromName}" <${options.from}>`,
    `To: <${OWN}>`,
    `Subject: ${options.subject}`,
    `Message-ID: ${options.messageId}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    options.body,
    "",
  ].join("\r\n");
}

describeE2E("messaging automations end to end (PostgreSQL + Mailpit)", () => {
  let prisma: (typeof import("@/lib/db"))["prisma"];
  let userId: string;
  const client = `client-${RUN}@automation-e2e.test`;
  const other = `other-${RUN}@automation-e2e.test`;
  const accounting = `compta-${RUN}@automation-e2e.test`;
  const accountingFor = (suffix: string) => `compta-${suffix}-${RUN}@automation-e2e.test`;

  beforeAll(async () => {
    fake.smtpPort = MAILPIT_SMTP_PORT;
    ({ prisma } = await import("@/lib/db"));
    const user = await prisma.user.create({
      data: {
        email: `automation-e2e-${RUN}@example.com`,
        passwordHash: "hashed",
        name: "Automation E2E",
      },
    });
    userId = user.id;
  });

  afterAll(async () => {
    if (!userId) return;
    await prisma.$executeRawUnsafe(
      `DELETE FROM public."MessagingAutomationLog" WHERE "userId" = $1`,
      userId,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM public."MessagingAutomationRule" WHERE "userId" = $1`,
      userId,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM public."BackgroundJob" WHERE "dedupeKey" LIKE $1`,
      `${userId}:%`,
    );
    await prisma.messagingAutoReplyLog.deleteMany({ where: { userId } });
    await prisma.messagingScheduledEmail.deleteMany({ where: { userId } });
    await prisma.messagingSavedResponse.deleteMany({ where: { userId } });
    await prisma.$executeRawUnsafe(
      `DELETE FROM public."MessagingInboxSyncState" WHERE "userId" = $1`,
      userId,
    );
    await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
  });

  it("answers with a saved response, forwards, honours the cooldown and never sends twice", async () => {
    const automations = await import("@/server/messaging-automations");
    const { runInboxAutomationsNow } = await import("@/server/messaging-jobs");

    const saved = await prisma.messagingSavedResponse.create({
      data: {
        userId,
        title: "Demande de devis",
        content:
          "<p>Bonjour {{sender_name}},</p><p>Merci pour votre demande « {{subject}} ». {{company_name}} vous répond sous 24 h.</p>",
        format: "HTML",
      },
    });
    const input = await automations.normalizeAutomationRuleInput(
      {
        name: "Devis",
        enabled: true,
        matchMode: "all",
        conditions: [{ field: "subject", operator: "contains", value: "devis" }],
        replyEnabled: true,
        replySavedResponseId: saved.id,
        replySubject: "Re: {{subject}}",
        replyBody: "",
        replyFormat: "HTML",
        replyCooldownHours: 24,
        forwardEnabled: true,
        forwardRecipients: [accounting.toUpperCase()],
        stopProcessing: false,
      },
      { savedResponseOwnerIds: [userId] },
    );
    const rule = await automations.createAutomationRule(userId, input);
    expect(rule.forwardRecipients).toEqual([accounting]);
    expect(rule.replySavedResponseId).toBe(saved.id);
    fake.autoReplyEnabled = true;

    const now = new Date();
    fake.inbox = [
      {
        uid: 101,
        receivedAt: now,
        raw: rawMail({
          from: client,
          fromName: "Sami Ben Ali",
          subject: `Demande de DEVIS ${RUN}`,
          body: "Bonjour, pouvez-vous m'envoyer un devis ?",
          messageId: `<devis-1-${RUN}@client.test>`,
        }),
      },
      {
        uid: 102,
        receivedAt: now,
        raw: rawMail({
          from: other,
          fromName: "Autre",
          subject: `Question ${RUN}`,
          body: "Une question générale.",
          messageId: `<question-${RUN}@client.test>`,
        }),
      },
      {
        uid: 103,
        receivedAt: now,
        raw: rawMail({
          from: client,
          fromName: "Sami Ben Ali",
          subject: `Relance devis ${RUN}`,
          body: "Relance.",
          messageId: `<devis-2-${RUN}@client.test>`,
        }),
      },
    ] satisfies InboxFixture[];

    // No IMAP server here: the copy to "Envoyés" fails and is only logged.
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    const quietError = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = await runInboxAutomationsNow({ userId, now }).finally(() => {
      quiet.mockRestore();
      quietError.mockRestore();
    });
    expect(run.deduped).toBe(false);
    expect(run.queue).toMatchObject({ failed: 0 });

    // Rule reply to the first message, cooldown skip on the follow-up.
    const toClient = await mailpitMessagesTo(client);
    expect(toClient.map((entry) => entry.Subject)).toEqual([`Re: Demande de DEVIS ${RUN}`]);
    const reply = await mailpitMessage(toClient[0]!.ID);
    expect(reply.HTML).toContain("Bonjour Sami Ben Ali");
    expect(reply.HTML).toContain(`« Demande de DEVIS ${RUN} »`);
    expect(reply.Text).toContain("Bonjour Sami Ben Ali");
    const replyHeaders = await mailpitHeaders(toClient[0]!.ID);
    expect(replyHeaders["In-Reply-To"]).toEqual([`<devis-1-${RUN}@client.test>`]);
    expect(replyHeaders["Auto-Submitted"]?.[0]).toMatch(/auto-replied/i);

    // The general auto-reply covers what no rule answered.
    const toOther = await mailpitMessagesTo(other);
    expect(toOther.map((entry) => entry.Subject)).toEqual(["Bien reçu"]);

    // Both "devis" messages were forwarded.
    const toAccounting = await mailpitMessagesTo(accounting);
    expect(toAccounting.map((entry) => entry.Subject).sort()).toEqual(
      [`Demande de DEVIS ${RUN}`, `Relance devis ${RUN}`].map((subject) =>
        expect.stringContaining(subject),
      ),
    );

    const activity = await automations.listAutomationActivity(userId);
    expect(
      activity
        .map((entry) => `${entry.action}:${entry.status}:${entry.subject}`)
        .sort(),
    ).toEqual(
      [
        `FORWARD:SENT:Demande de DEVIS ${RUN}`,
        `FORWARD:SENT:Relance devis ${RUN}`,
        `REPLY:SENT:Demande de DEVIS ${RUN}`,
        `REPLY:SENT:Question ${RUN}`,
        `REPLY:SKIPPED:Relance devis ${RUN}`,
      ].sort(),
    );
    expect(
      activity.find((entry) => entry.subject === `Question ${RUN}`)?.ruleKey,
    ).toBe("auto-reply");
    const forwardLog = activity.find((entry) => entry.action === "FORWARD");
    expect(forwardLog?.recipients).toEqual([accounting]);
    const storedTypes = await prisma.$queryRawUnsafe<Array<{ t: string; s: string }>>(
      `SELECT DISTINCT jsonb_typeof("targetRecipients") AS t, jsonb_typeof("sentRecipients") AS s
       FROM public."MessagingAutomationLog" WHERE "userId" = $1`,
      userId,
    );
    expect(storedTypes).toEqual([{ t: "array", s: "array" }]);

    // A replayed job (crash after sending, duplicate queue entry) sends nothing.
    const replay = await automations.processInboxMessageAutomation({
      userId,
      mailbox: "inbox",
      uidValidity: 7,
      uid: 101,
    });
    expect(replay.status).toBe("done");
    expect(await mailpitMessagesTo(client)).toHaveLength(1);
    expect(await mailpitMessagesTo(accounting)).toHaveLength(2);
    expect(await mailpitMessagesTo(other)).toHaveLength(1);

    // The queue pass leaves the cursor after the newest message.
    const cursor = await prisma.$queryRawUnsafe<Array<{ a: number; b: number }>>(
      `SELECT "lastInboxAutomationUid" AS a, "lastInboxAutoReplyUid" AS b
       FROM public."MessagingInboxSyncState" WHERE "userId" = $1`,
      userId,
    );
    expect(cursor[0]).toMatchObject({ a: 103, b: 103 });
  }, 60_000);

  it("edits, reorders, pauses and deletes rules", async () => {
    const automations = await import("@/server/messaging-automations");
    const base = {
      enabled: true,
      matchMode: "any" as const,
      conditions: [{ field: "from" as const, operator: "ends_with" as const, value: "@client.tn" }],
      replyEnabled: false,
      replySavedResponseId: null,
      replySubject: "",
      replyBody: "",
      replyFormat: "PLAINTEXT" as const,
      replyCooldownHours: 24,
      forwardEnabled: true,
      forwardRecipients: [accountingFor("a")],
      stopProcessing: false,
    };
    const first = await automations.createAutomationRule(
      userId,
      await automations.normalizeAutomationRuleInput(
        { ...base, name: "Premier" },
        { savedResponseOwnerIds: [userId] },
      ),
    );
    const second = await automations.createAutomationRule(
      userId,
      await automations.normalizeAutomationRuleInput(
        { ...base, name: "Second" },
        { savedResponseOwnerIds: [userId] },
      ),
    );
    const updated = await automations.updateAutomationRule(userId, second.id, {
      ...base,
      name: "Second (modifié)",
      conditions: [{ field: "subject", operator: "contains", value: "urgent" }],
      forwardRecipients: [accountingFor("b"), accountingFor("c")],
      replySubject: "Re: {{subject}}",
    });
    expect(updated.conditions).toEqual([
      { field: "subject", operator: "contains", value: "urgent" },
    ]);
    expect(updated.forwardRecipients).toEqual([accountingFor("b"), accountingFor("c")]);

    await automations.moveAutomationRule(userId, second.id, "up");
    const names = (await automations.listAutomationRules(userId))
      .filter((rule) => [first.id, second.id].includes(rule.id))
      .map((rule) => rule.name);
    expect(names).toEqual(["Second (modifié)", "Premier"]);

    await automations.setAutomationRuleEnabled(userId, first.id, false);
    const enabled = await automations.listAutomationRules(userId, { enabledOnly: true });
    expect(enabled.map((rule) => rule.id)).not.toContain(first.id);

    await automations.deleteAutomationRule(userId, first.id);
    await automations.deleteAutomationRule(userId, second.id);
    await expect(automations.deleteAutomationRule(userId, second.id)).rejects.toThrow(
      "Automatisation introuvable.",
    );
  });

  it("retries a scheduled e-mail after a refused connection, then sends it", async () => {
    const { scheduleEmailDraft, runScheduledEmailDispatchCycle } = await import(
      "@/server/messaging-scheduled"
    );
    const recipient = `scheduled-${RUN}@automation-e2e.test`;
    const scheduled = await scheduleEmailDraft({
      userId,
      to: [recipient],
      subject: `Planifié ${RUN}`,
      text: "Bonjour, voici le message planifié.",
      html: "<p>Bonjour, voici le message planifié.</p>",
      sendAt: new Date(Date.now() + 60_000),
      attachments: [],
    });
    await prisma.messagingScheduledEmail.update({
      where: { id: scheduled.id },
      data: { sendAt: new Date(Date.now() - 1_000) },
    });

    // Nothing listens on port 1: a refused connection, nothing delivered.
    fake.smtpPort = 1;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runScheduledEmailDispatchCycle();
    warn.mockRestore();
    // attempts / nextAttemptAt are not in the static Prisma types: read them in SQL.
    const [retrying] = await prisma.$queryRawUnsafe<
      Array<{ status: string; attempts: number; failureReason: string; nextAttemptAt: Date }>
    >(
      `SELECT "status"::text AS status, "attempts", "failureReason", "nextAttemptAt"
       FROM public."MessagingScheduledEmail" WHERE "id" = $1`,
      scheduled.id,
    );
    expect(retrying!.status).toBe("PENDING");
    expect(retrying!.attempts).toBe(1);
    expect(retrying!.failureReason).toMatch(/^Nouvel essai automatique \(1\/3\)/);
    const wait = new Date(retrying!.nextAttemptAt).getTime() - Date.now();
    expect(wait).toBeGreaterThan(60_000);
    expect(wait).toBeLessThanOrEqual(2 * 60_000);

    // Not picked up again before the retry time.
    fake.smtpPort = MAILPIT_SMTP_PORT;
    await runScheduledEmailDispatchCycle();
    expect(await mailpitMessagesTo(recipient)).toHaveLength(0);

    await prisma.$executeRawUnsafe(
      `UPDATE public."MessagingScheduledEmail" SET "nextAttemptAt" = NOW() - interval '1 second' WHERE "id" = $1`,
      scheduled.id,
    );
    await runScheduledEmailDispatchCycle();
    const sent = await prisma.messagingScheduledEmail.findUniqueOrThrow({
      where: { id: scheduled.id },
    });
    expect(sent.status).toBe("SENT");
    expect((await mailpitMessagesTo(recipient)).map((entry) => entry.Subject)).toEqual([
      `Planifié ${RUN}`,
    ]);
  }, 60_000);
});
