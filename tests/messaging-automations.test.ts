import { beforeEach, describe, expect, it, vi } from "vitest";
import { simpleParser } from "mailparser";

// In-memory stand-in for the MessagingAutomationLog table, driven by the SQL
// text the engine sends, so idempotency and retries are exercised for real.
type LogRow = {
  id: string;
  ruleKey: string;
  action: string;
  uidValidity: number;
  uid: number;
  senderEmail: string | null;
  status: string;
  attempts: number;
  sentRecipients: string[];
  sentAt: Date | null;
  lastError: string | null;
};

const state = vi.hoisted(() => ({
  logs: [] as Array<Record<string, unknown>>,
  rules: [] as Array<Record<string, unknown>>,
  savedResponses: new Map<string, { content: string; format: string }>(),
  credentials: null as unknown,
  message: null as unknown,
  autoReplyLogs: [] as Array<Record<string, unknown>>,
  sentReplies: [] as Array<Record<string, unknown>>,
  forwardCalls: [] as Array<{ targets: string[]; failOn?: string }>,
  failForwardTo: null as string | null,
}));

function sqlText(fragment: { strings: string[] }) {
  return fragment.strings.join("?").replace(/\s+/g, " ");
}

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: vi.fn(async (fragment: { strings: string[]; values: unknown[] }) => {
      const text = sqlText(fragment);
      const v = fragment.values;
      const logs = state.logs as unknown as LogRow[];
      if (text.startsWith(' SELECT * FROM public."MessagingAutomationRule"')) {
        return state.rules;
      }
      if (text.includes('INSERT INTO public."MessagingAutomationLog"')) {
        const [id, , ruleKey, , action, uidValidity, uid, , , senderEmail] = v as [
          string, string, string, string, string, number, number, string, string, string,
        ];
        const exists = logs.find(
          (row) =>
            row.ruleKey === ruleKey &&
            row.action === action &&
            row.uidValidity === uidValidity &&
            row.uid === uid,
        );
        if (exists) return [];
        const row: LogRow = {
          id, ruleKey, action, uidValidity, uid, senderEmail,
          status: "SENDING", attempts: 1, sentRecipients: [], sentAt: null, lastError: null,
        };
        logs.push(row);
        return [{ id, attempts: 1, sentRecipients: [] }];
      }
      if (text.includes('UPDATE public."MessagingAutomationLog" SET "status" = \'SENDING\'')) {
        // lastAttemptAt, updatedAt, userId, ruleKey, action, uidValidity, uid, …
        const [, , , ruleKey, action, uidValidity, uid] = v as [
          Date, Date, string, string, string, number, number,
        ];
        const row = logs.find(
          (entry) =>
            entry.ruleKey === ruleKey &&
            entry.action === action &&
            entry.uidValidity === uidValidity &&
            entry.uid === uid &&
            entry.status === "FAILED",
        );
        if (!row) return [];
        row.status = "SENDING";
        row.attempts += 1;
        return [{ id: row.id, attempts: row.attempts, sentRecipients: row.sentRecipients }];
      }
      if (text.includes('SELECT "id" FROM public."MessagingAutomationLog"')) {
        const [, ruleKey, senderEmail, since, excludeId] = v as [
          string, string, string, Date, string,
        ];
        return logs
          .filter(
            (row) =>
              row.ruleKey === ruleKey &&
              row.action === "REPLY" &&
              row.status === "SENT" &&
              row.senderEmail === senderEmail &&
              row.sentAt !== null &&
              row.sentAt >= since &&
              row.id !== excludeId,
          )
          .map((row) => ({ id: row.id }));
      }
      if (text.includes('FROM public."MessagingSavedResponse"')) {
        const saved = state.savedResponses.get(v[0] as string);
        return saved ? [saved] : [];
      }
      throw new Error(`Unexpected query: ${text}`);
    }),
    $executeRaw: vi.fn(async (fragment: { strings: string[]; values: unknown[] }) => {
      const text = sqlText(fragment);
      const v = fragment.values;
      const logs = state.logs as unknown as LogRow[];
      if (text.includes('SET "status" = ?')) {
        const [status, lastError, , sent, id] = v as [string, string | null, string, string | null, string];
        const row = logs.find((entry) => entry.id === id)!;
        row.status = status;
        row.lastError = lastError;
        if (status === "SENT") row.sentAt = new Date();
        if (sent) row.sentRecipients = JSON.parse(sent);
        return 1;
      }
      if (text.includes('SET "sentRecipients" = ?')) {
        const [sent, id] = v as [string, string];
        logs.find((entry) => entry.id === id)!.sentRecipients = JSON.parse(sent);
        return 1;
      }
      throw new Error(`Unexpected statement: ${text}`);
    }),
    messagingAutoReplyLog: {
      findFirst: vi.fn(async ({ where }: { where: { senderEmail: string; replyType: string } }) =>
        state.autoReplyLogs.find(
          (entry) =>
            entry.senderEmail === where.senderEmail && entry.replyType === where.replyType,
        ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.autoReplyLogs.push(data);
        return data;
      }),
    },
  },
}));

vi.mock("@/server/settings", () => ({
  getSettings: vi.fn(async () => ({
    companyName: "Techno Smart",
    email: "contact@techno-smart.net",
    phone: "+216 70 000 000",
    address: "Tunis",
  })),
}));

vi.mock("@/server/messaging", () => ({
  getMessagingCredentials: vi.fn(async () => state.credentials),
  fetchInboxMessageForAutomation: vi.fn(async () => state.message),
  normalizeForwardingEmailAddresses: (values: string[]) =>
    values.map((value) => value.trim().toLowerCase()).filter(Boolean),
  automationInternals: {
    normalizeEmailAddress: (value: string | null | undefined) => {
      if (!value) return null;
      const match = value.match(/<([^>]+)>/);
      const email = (match ? match[1]! : value).trim().toLowerCase();
      return email.includes("@") ? email : null;
    },
    shouldSkipAutoResponse: (parsed: { headers: Map<string, unknown> }, address: string) =>
      address.includes("no-reply") || parsed.headers.has("auto-submitted"),
    hasAutoForwardLoopHeader: (parsed: { headers: Map<string, unknown> }) =>
      parsed.headers.has("x-messagerie-auto-forward"),
    createSmtpTransport: () => ({}),
    sendAutomatedReplyEmail: vi.fn(async (options: Record<string, unknown>) => {
      state.sentReplies.push(options);
    }),
    sendAutoForwardedMessage: vi.fn(
      async (options: {
        targetRecipients: string[];
        sentRecipients: Set<string>;
        onRecipientSent: (sent: string[]) => Promise<void>;
      }) => {
        state.forwardCalls.push({ targets: [...options.targetRecipients] });
        for (const recipient of options.targetRecipients) {
          if (options.sentRecipients.has(recipient)) continue;
          if (recipient === state.failForwardTo) {
            throw new Error(`Transfert refusé pour ${recipient}`);
          }
          options.sentRecipients.add(recipient);
          await options.onRecipientSent(Array.from(options.sentRecipients));
        }
      },
    ),
    isAutoReplyFeatureEnabled: (credentials: { autoReply: { enabled: boolean } }) =>
      credentials.autoReply.enabled,
    isVacationModeActive: () => false,
    formatVacationReturnDate: () => null,
    htmlToPlainText: (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    truncateLogError: (error: unknown) =>
      error instanceof Error ? error.message : String(error),
    normalizeAttemptCount: (value: unknown) => Number(value),
    AUTO_REPLY_COOLDOWN_MS: 24 * 60 * 60 * 1000,
  },
}));

import { processInboxMessageAutomation } from "@/server/messaging-automations";

const NOW = new Date("2026-12-03T10:00:00Z");
const PAYLOAD = { userId: "tenant", mailbox: "inbox" as const, uidValidity: 9, uid: 501 };

function credentials(overrides: Record<string, unknown> = {}) {
  return {
    fromEmail: "contact@techno-smart.net",
    senderName: "Techno Smart",
    senderLogoUrl: null,
    imap: { host: "imap", port: 993, secure: true, user: "u", password: "p" },
    smtp: {
      host: "smtp", port: 465, secure: true, user: "u", password: "p",
      fromEmail: "contact@techno-smart.net",
    },
    spamFilterEnabled: true,
    trackingEnabled: true,
    autoForward: { enabled: false, recipients: [] as string[] },
    autoReply: { enabled: false, subject: "Bien reçu", body: "Nous avons bien reçu votre e-mail." },
    vacation: {
      enabled: false, subject: "", message: "", startDate: null, endDate: null, backupEmail: null,
    },
    ...overrides,
  };
}

async function message(options: {
  from?: string;
  subject?: string;
  headers?: string;
  receivedAt?: Date;
} = {}) {
  const from = options.from ?? "Sami Ben Ali <sami@client.tn>";
  const raw = [
    `From: ${from}`,
    "To: contact@techno-smart.net",
    `Subject: ${options.subject ?? "Demande de devis"}`,
    "Message-ID: <abc123@client.tn>",
    options.headers ?? "",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Bonjour, pouvez-vous m'envoyer un devis ?",
  ]
    .filter((line, index) => line !== "" || index > 4)
    .join("\r\n");
  const parsed = await simpleParser(raw);
  const address = from.match(/<([^>]+)>/)?.[1] ?? from;
  return {
    metadata: {
      uid: PAYLOAD.uid,
      messageId: "<abc123@client.tn>",
      subject: parsed.subject ?? "",
      fromAddress: address,
      replyToAddress: null,
      parsed,
    },
    rawSource: Buffer.from(raw),
    receivedAt: options.receivedAt ?? new Date(NOW.getTime() - 60_000),
  };
}

function ruleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "rule-devis",
    name: "Devis",
    enabled: true,
    position: 0,
    matchMode: "all",
    conditions: [{ field: "subject", operator: "contains", value: "devis" }],
    replyEnabled: true,
    replySavedResponseId: null,
    replySubject: "Re: {{subject}}",
    replyBody: "Bonjour {{sender_name}}, votre demande de devis est bien reçue. {{invoice_number}}— {{company_name}}",
    replyFormat: "PLAINTEXT",
    replyCooldownHours: 24,
    forwardEnabled: false,
    forwardRecipients: [],
    stopProcessing: false,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...overrides,
  };
}

const logs = () => state.logs as unknown as LogRow[];

describe("inbox message automation", () => {
  beforeEach(async () => {
    state.logs = [];
    state.rules = [];
    state.savedResponses.clear();
    state.autoReplyLogs = [];
    state.sentReplies = [];
    state.forwardCalls = [];
    state.failForwardTo = null;
    state.credentials = credentials();
    state.message = await message();
  });

  it("answers with the matching rule instead of the general auto-reply", async () => {
    state.credentials = credentials({
      autoReply: { enabled: true, subject: "Bien reçu", body: "Merci." },
    });
    state.rules = [ruleRow()];

    const result = await processInboxMessageAutomation(PAYLOAD, NOW);

    expect(result).toMatchObject({ status: "done", reply: "rule:rule-devis" });
    expect(state.sentReplies).toHaveLength(1);
    expect(state.sentReplies[0]).toMatchObject({
      to: "sami@client.tn",
      subject: "Re: Demande de devis",
      body: "Bonjour Sami Ben Ali, votre demande de devis est bien reçue. — Techno Smart",
      inReplyTo: "<abc123@client.tn>",
    });
    expect(state.autoReplyLogs).toHaveLength(0);
    expect(logs()).toMatchObject([{ ruleKey: "rule:rule-devis", status: "SENT" }]);
  });

  it("sends a saved response in HTML with its plain-text version", async () => {
    state.savedResponses.set("saved-1", {
      content: "<p>Bonjour {{client_name}}, merci !</p>",
      format: "HTML",
    });
    state.rules = [ruleRow({ replySavedResponseId: "saved-1", replyBody: "" })];

    await processInboxMessageAutomation(PAYLOAD, NOW);

    expect(state.sentReplies[0]).toMatchObject({
      bodyHtml: "<p>Bonjour Sami Ben Ali, merci !</p>",
      body: "Bonjour Sami Ben Ali, merci !",
    });
  });

  it("falls back to the general auto-reply when no rule matches", async () => {
    state.credentials = credentials({
      autoReply: { enabled: true, subject: "Bien reçu", body: "Merci." },
    });
    state.rules = [ruleRow({ conditions: [{ field: "subject", operator: "contains", value: "facture" }] })];

    const result = await processInboxMessageAutomation(PAYLOAD, NOW);

    expect(result).toMatchObject({ status: "done", reply: "global" });
    expect(state.sentReplies[0]).toMatchObject({ subject: "Bien reçu", body: "Merci." });
    expect(state.autoReplyLogs).toMatchObject([{ senderEmail: "sami@client.tn", replyType: "STANDARD" }]);
  });

  it("answers a sender once per cooldown window", async () => {
    state.rules = [ruleRow()];
    await processInboxMessageAutomation(PAYLOAD, NOW);
    await processInboxMessageAutomation({ ...PAYLOAD, uid: 502 }, NOW);

    expect(state.sentReplies).toHaveLength(1);
    expect(logs().map((row) => row.status)).toEqual(["SENT", "SKIPPED"]);
  });

  it("never sends the same action twice for one message", async () => {
    state.rules = [ruleRow()];
    await processInboxMessageAutomation(PAYLOAD, NOW);
    await processInboxMessageAutomation(PAYLOAD, NOW);
    expect(state.sentReplies).toHaveLength(1);
    expect(logs()).toHaveLength(1);
  });

  it("forwards without duplicating the global forward list or the own address", async () => {
    state.credentials = credentials({
      autoForward: { enabled: true, recipients: ["boss@exemple.com"] },
    });
    state.rules = [
      ruleRow({
        replyEnabled: false,
        forwardEnabled: true,
        forwardRecipients: ["boss@exemple.com", "compta@exemple.com", "contact@techno-smart.net"],
      }),
    ];

    await processInboxMessageAutomation(PAYLOAD, NOW);

    expect(state.forwardCalls).toEqual([{ targets: ["compta@exemple.com"] }]);
    expect(logs()).toMatchObject([
      { action: "FORWARD", status: "SENT", sentRecipients: ["compta@exemple.com"] },
    ]);
  });

  it("retries only the recipients a failed forward did not reach", async () => {
    state.rules = [
      ruleRow({
        forwardEnabled: true,
        forwardRecipients: ["a@exemple.com", "b@exemple.com"],
      }),
    ];
    state.failForwardTo = "b@exemple.com";

    await expect(processInboxMessageAutomation(PAYLOAD, NOW)).rejects.toThrow(
      /Automatisation incomplète/,
    );
    expect(state.sentReplies).toHaveLength(1);
    expect(logs().find((row) => row.action === "FORWARD")).toMatchObject({
      status: "FAILED",
      sentRecipients: ["a@exemple.com"],
    });

    state.failForwardTo = null;
    await processInboxMessageAutomation(PAYLOAD, NOW);

    expect(state.sentReplies).toHaveLength(1);
    const forward = logs().find((row) => row.action === "FORWARD")!;
    expect(forward).toMatchObject({
      status: "SENT",
      attempts: 2,
      sentRecipients: ["a@exemple.com", "b@exemple.com"],
    });
  });

  it("does not answer automated senders but still forwards their mail", async () => {
    state.message = await message({ from: "Banque <no-reply@banque.tn>" });
    state.rules = [
      ruleRow({
        conditions: [],
        forwardEnabled: true,
        forwardRecipients: ["compta@exemple.com"],
      }),
    ];

    const result = await processInboxMessageAutomation(PAYLOAD, NOW);

    expect(result).toMatchObject({ status: "done", reply: null, forwards: 1 });
    expect(state.sentReplies).toHaveLength(0);
    expect(state.forwardCalls).toHaveLength(1);
  });

  it("leaves old mail and our own forwards alone", async () => {
    state.rules = [ruleRow({ conditions: [] })];
    state.message = await message({ receivedAt: new Date("2026-11-01T00:00:00Z") });
    expect(await processInboxMessageAutomation(PAYLOAD, NOW)).toEqual({
      status: "skipped",
      reason: "message-too-old",
    });

    state.message = await message({ headers: "X-Messagerie-Auto-Forward: 1" });
    expect(await processInboxMessageAutomation(PAYLOAD, NOW)).toEqual({
      status: "skipped",
      reason: "auto-forwarded-message",
    });
    expect(state.sentReplies).toHaveLength(0);
  });

  it("does nothing when no automation is active", async () => {
    expect(await processInboxMessageAutomation(PAYLOAD, NOW)).toEqual({
      status: "skipped",
      reason: "no-active-automation",
    });
  });
});
