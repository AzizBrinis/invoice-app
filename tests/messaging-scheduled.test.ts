import { beforeEach, describe, expect, it, vi } from "vitest";
import { cancelScheduledEmail, runScheduledEmailDispatchCycle } from "@/server/messaging-scheduled";

const { emails, send, executeRaw } = vi.hoisted(() => ({
  emails: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  send: vi.fn(),
  executeRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { messagingScheduledEmail: emails, $executeRaw: executeRaw },
}));

function smtpError(message: string, props: Record<string, unknown>) {
  // Same shape as sendEmailMessageForUser: nodemailer's error kept as cause.
  return new Error(`Échec de l'envoi du message: ${message}`, {
    cause: Object.assign(new Error(message), props),
  });
}

const dueEmail = (overrides: Record<string, unknown> = {}) => ({
  id: "due", userId: "tenant", to: ["client@example.test"], attachments: [],
  subject: "Relance", text: "Message", html: "Message", attempts: 0, nextAttemptAt: null,
  ...overrides,
});
vi.mock("@/server/messaging", () => ({
  resolveUserId: async () => "tenant",
  getMessagingCredentials: async () => ({}),
  sendEmailMessageForUser: send,
}));

describe("scheduled email dispatch", () => {
  beforeEach(() => vi.resetAllMocks());

  it("recovers abandoned sends on each tick without retrying delivery", async () => {
    emails.findMany.mockResolvedValue([]);
    await runScheduledEmailDispatchCycle();
    await runScheduledEmailDispatchCycle();
    expect(emails.updateMany).toHaveBeenCalledTimes(2);
    expect(emails.updateMany).toHaveBeenLastCalledWith({
      where: { status: "SENDING", updatedAt: { lt: expect.any(Date) } },
      data: { status: "FAILED", failureReason: expect.stringContaining("Vérifiez") },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("rechecks the deadline when claiming a selected email", async () => {
    emails.findMany.mockResolvedValue([{ id: "rescheduled" }]);
    emails.updateMany.mockResolvedValue({ count: 0 });
    await runScheduledEmailDispatchCycle();
    const cutoff = emails.findMany.mock.calls[0][0].where.sendAt.lte;
    expect(emails.updateMany).toHaveBeenCalledWith({
      where: { id: "rescheduled", status: "PENDING", sendAt: { lte: cutoff } },
      data: { status: "SENDING" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps an accepted delivery out of retry when saving its result fails", async () => {
    emails.findMany.mockResolvedValue([{
      id: "accepted", userId: "tenant", to: ["test@example.test"], attachments: [],
      subject: "Test", text: "Message", html: "Message",
    }]);
    emails.updateMany.mockResolvedValue({ count: 1 });
    emails.update.mockRejectedValue(new Error("database offline"));
    await expect(runScheduledEmailDispatchCycle()).rejects.toThrow("database offline");
    expect(send).toHaveBeenCalledOnce();
    expect(emails.update).toHaveBeenCalledTimes(1);
    expect(emails.update).toHaveBeenCalledWith({
      where: { id: "accepted" },
      data: { status: "SENT", sentAt: expect.any(Date), failureReason: null },
    });
  });

  it("retries later when the SMTP server could not be reached", async () => {
    emails.findMany.mockResolvedValue([dueEmail()]);
    emails.updateMany.mockResolvedValue({ count: 1 });
    send.mockRejectedValue(
      smtpError("connect ECONNREFUSED", {
        code: "ESOCKET",
        originalCode: "ECONNREFUSED",
        command: "CONN",
      }),
    );
    await runScheduledEmailDispatchCycle();
    expect(emails.update).not.toHaveBeenCalled();
    const statement = executeRaw.mock.calls.at(-1)![0] as { strings: string[]; values: unknown[] };
    expect(statement.strings.join("?")).toContain(`"status" = 'PENDING'`);
    expect(statement.values[0]).toBeInstanceOf(Date);
    expect(statement.values[1]).toMatch(/^Nouvel essai automatique \(1\/3\)/);
  });

  it("retries when the server never answered the connection", async () => {
    for (const cause of [
      { code: "ETIMEDOUT", command: "CONN", timeoutType: "CONNECT_TIMEOUT" },
      { code: "ETIMEDOUT", command: "CONN", timeoutType: "GREETING_TIMEOUT" },
      { code: "EDNS", command: "CONN" },
    ]) {
      vi.resetAllMocks();
      emails.findMany.mockResolvedValue([dueEmail()]);
      emails.updateMany.mockResolvedValue({ count: 1 });
      send.mockRejectedValue(smtpError("unreachable", cause));
      await runScheduledEmailDispatchCycle();
      expect(executeRaw).toHaveBeenCalledOnce();
      expect(emails.update).not.toHaveBeenCalled();
    }
  });

  it("retries on a temporary 4xx refusal", async () => {
    emails.findMany.mockResolvedValue([dueEmail({ attempts: 2 })]);
    emails.updateMany.mockResolvedValue({ count: 1 });
    send.mockRejectedValue(smtpError("451 Try again later", { code: "EENVELOPE", responseCode: 451 }));
    await runScheduledEmailDispatchCycle();
    expect(executeRaw).toHaveBeenCalledOnce();
    expect(emails.update).not.toHaveBeenCalled();
  });

  it("never retries when the server may already have the message", async () => {
    for (const cause of [
      // nodemailer reports a mid-transfer socket timeout as ETIMEDOUT/CONN too
      { code: "ETIMEDOUT", command: "CONN", timeoutType: "SOCKET_TIMEOUT" },
      { code: "ECONNECTION", command: "CONN" }, // closed while a send was pending
      { code: "ESOCKET", originalCode: "ECONNRESET" },
      { code: "EMESSAGE", responseCode: 550 },
    ]) {
      vi.resetAllMocks();
      emails.findMany.mockResolvedValue([dueEmail()]);
      emails.updateMany.mockResolvedValue({ count: 1 });
      send.mockRejectedValue(smtpError("failed", cause));
      await runScheduledEmailDispatchCycle();
      expect(executeRaw).not.toHaveBeenCalled();
      expect(emails.update).toHaveBeenCalledWith({
        where: { id: "due" },
        data: { status: "FAILED", failureReason: expect.stringContaining("failed") },
      });
    }
  });

  it("does not retry multi-recipient e-mails or past the retry limit", async () => {
    for (const email of [
      dueEmail({ cc: ["second@example.test"] }),
      dueEmail({ attempts: 3 }),
    ]) {
      vi.resetAllMocks();
      emails.findMany.mockResolvedValue([email]);
      emails.updateMany.mockResolvedValue({ count: 1 });
      send.mockRejectedValue(smtpError("refused", { code: "EDNS" }));
      await runScheduledEmailDispatchCycle();
      expect(executeRaw).not.toHaveBeenCalled();
      expect(emails.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
      );
    }
  });

  it("waits for the retry time before sending again", async () => {
    emails.findMany.mockResolvedValue([
      dueEmail({ nextAttemptAt: new Date(Date.now() + 60_000) }),
    ]);
    await runScheduledEmailDispatchCycle();
    expect(send).not.toHaveBeenCalled();
    expect(emails.updateMany).toHaveBeenCalledTimes(1); // stale SENDING recovery only
  });

  it("refuses cancellation once delivery has claimed the email", async () => {
    emails.updateMany.mockResolvedValue({ count: 0 });
    await expect(cancelScheduledEmail({ id: "claimed" })).rejects.toThrow("annuler");
    expect(emails.updateMany).toHaveBeenCalledWith({
      where: { id: "claimed", userId: "tenant", status: { in: ["PENDING", "FAILED"] } },
      data: { status: "CANCELLED", canceledAt: expect.any(Date), failureReason: null },
    });
  });
});
