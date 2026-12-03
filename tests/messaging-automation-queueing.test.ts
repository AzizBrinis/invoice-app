import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxListItem } from "@/server/messaging";

const { enqueueJob, executeRaw } = vi.hoisted(() => ({
  enqueueJob: vi.fn(),
  executeRaw: vi.fn(),
}));

vi.mock("@/server/background-jobs", () => ({ enqueueJob }));
vi.mock("@/lib/db", () => ({ prisma: { $executeRaw: executeRaw } }));

import { __testables } from "@/server/messaging";

const { processInboxAutomationQueueing } = __testables;

const item = (uid: number): MailboxListItem => ({
  uid,
  messageId: `mid-${uid}`,
  subject: `Message ${uid}`,
  from: "client@example.test",
  to: ["contact@example.test"],
  date: new Date().toISOString(),
  seen: false,
  hasAttachments: false,
  tracking: null,
});

function savedCursor(): number | null {
  const statement = executeRaw.mock.calls.at(-1)?.[0] as
    | { values: unknown[] }
    | undefined;
  return statement ? (statement.values[1] as number | null) : null;
}

describe("inbox automation queueing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    enqueueJob.mockImplementation(async () => ({ deduped: false, job: { id: "job" } }));
  });

  it("starts after the whole inbox on the first pass, answering nothing", async () => {
    const result = await processInboxAutomationQueueing({
      userId: "tenant",
      messages: [item(301), item(350)],
      uidValidity: 9,
      nextUid: 900,
      lastSeenUid: 0,
      active: true,
      bootstrapMode: "skip",
    });
    expect(result).toMatchObject({ queued: 0, bootstrapped: true, lastSeenUid: 899 });
    expect(enqueueJob).not.toHaveBeenCalled();
    expect(savedCursor()).toBe(899);
  });

  it("queues one job per new message, keyed by mailbox identity", async () => {
    const result = await processInboxAutomationQueueing({
      userId: "tenant",
      messages: [item(41), item(42), item(43)],
      uidValidity: 9,
      nextUid: 44,
      lastSeenUid: 41,
      active: true,
      bootstrapMode: "skip",
    });
    expect(result).toMatchObject({ considered: 2, queued: 2, failed: 0 });
    expect(enqueueJob.mock.calls.map(([options]) => options.dedupeKey)).toEqual([
      "tenant:inbox:9:42",
      "tenant:inbox:9:43",
    ]);
    expect(enqueueJob).toHaveBeenCalledWith(
      expect.objectContaining({ type: "messaging.inboxMessageAutomation" }),
    );
    expect(savedCursor()).toBe(43);
  });

  it("keeps the cursor current while nothing is switched on", async () => {
    const result = await processInboxAutomationQueueing({
      userId: "tenant",
      messages: [item(42), item(43)],
      uidValidity: 9,
      nextUid: 44,
      lastSeenUid: 41,
      active: false,
      bootstrapMode: "skip",
    });
    expect(result).toMatchObject({ considered: 0, queued: 0 });
    expect(enqueueJob).not.toHaveBeenCalled();
    expect(savedCursor()).toBe(43);
  });

  it("does not move past a message that could not be queued", async () => {
    enqueueJob
      .mockResolvedValueOnce({ deduped: false, job: { id: "a" } })
      .mockRejectedValueOnce(new Error("database busy"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await processInboxAutomationQueueing({
      userId: "tenant",
      messages: [item(42), item(43)],
      uidValidity: 9,
      nextUid: 44,
      lastSeenUid: 41,
      active: true,
      bootstrapMode: "skip",
    });
    warn.mockRestore();
    expect(result.failed).toBe(1);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("keeps the legacy auto-reply cursor in step for a rollback", async () => {
    await processInboxAutomationQueueing({
      userId: "tenant",
      messages: [item(42)],
      uidValidity: 9,
      nextUid: 43,
      lastSeenUid: 41,
      active: true,
      bootstrapMode: "skip",
    });
    const statement = executeRaw.mock.calls[0]![0] as { strings: string[]; values: unknown[] };
    expect(statement.strings.join("?")).toContain('"lastInboxAutoReplyUid"');
    expect(statement.values.slice(1, 3)).toEqual([42, 42]);
  });
});
