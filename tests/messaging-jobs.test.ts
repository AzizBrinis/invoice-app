import { describe, expect, it, vi } from "vitest";
import { __testables as messagingJobsTestables } from "@/server/messaging-jobs";
import { __testables as messagingTestables } from "@/server/messaging";
import type { MailboxListItem } from "@/server/messaging";

function candidate(
  overrides: Partial<{
    userId: string;
    autoReplyEnabled: boolean;
    vacationModeEnabled: boolean;
    vacationStartDate: Date | null;
    vacationEndDate: Date | null;
    autoForwardActive: boolean;
    hasRules: boolean;
  }> = {},
) {
  return {
    userId: "tenant",
    autoReplyEnabled: false,
    vacationModeEnabled: false,
    vacationStartDate: null,
    vacationEndDate: null,
    autoForwardActive: false,
    hasRules: false,
    ...overrides,
  };
}

function fakeRuntime(overrides: Record<string, unknown> = {}) {
  return {
    enqueueJob: vi.fn(async ({ type }: { type: string }) => ({
      deduped: false,
      job: { id: `job-${type}` },
    })),
    processJobQueue: vi.fn(async () => ({
      processed: 0,
      completed: 0,
      failed: 0,
      retried: 0,
      skipped: 0,
      details: [],
    })),
    runScheduledEmailDispatchCycle: vi.fn(),
    runInboxAutomationSweepForUser: vi.fn(),
    processInboxMessageAutomation: vi.fn(),
    forwardInboxMessageForUser: vi.fn(),
    isMessagingLocalSyncServerEnabled: vi.fn(() => false),
    getMessagingLocalSyncPreference: vi.fn(async () => false),
    listMessagingMailboxLocalSyncStates: vi.fn(),
    syncMessagingMailboxToLocal: vi.fn(),
    syncMessagingMailboxesToLocal: vi.fn(),
    purgeMessagingLocalSyncData: vi.fn(),
    findInboxAutomationCandidates: vi.fn(async () => []),
    findEnabledLocalSyncUsers: vi.fn(async () => []),
    findLocalSyncStatesForUsers: vi.fn(async () => []),
    findUsersWithLocalSyncData: vi.fn(async () => []),
    findLocalSyncSettings: vi.fn(async () => []),
    ...overrides,
  };
}

describe("messaging job scheduler", () => {
  it("schedules auto replies when the standard autoresponder is enabled", () => {
    const { shouldScheduleAutoReply } = messagingJobsTestables;
    const now = new Date("2025-01-01T10:00:00Z");
    expect(
      shouldScheduleAutoReply(
        {
          autoReplyEnabled: true,
          vacationModeEnabled: false,
          vacationStartDate: null,
          vacationEndDate: null,
        },
        now,
      ),
    ).toBe(true);
  });

  it("only schedules vacation replies during the selected window", () => {
    const { shouldScheduleAutoReply } = messagingJobsTestables;
    const start = new Date("2025-08-10T00:00:00Z");
    const end = new Date("2025-08-15T00:00:00Z");

    expect(
      shouldScheduleAutoReply(
        {
          autoReplyEnabled: false,
          vacationModeEnabled: true,
          vacationStartDate: start,
          vacationEndDate: end,
        },
        new Date("2025-08-12T12:00:00Z"),
      ),
    ).toBe(true);

    expect(
      shouldScheduleAutoReply(
        {
          autoReplyEnabled: false,
          vacationModeEnabled: true,
          vacationStartDate: start,
          vacationEndDate: end,
        },
        new Date("2025-09-01T12:00:00Z"),
      ),
    ).toBe(false);
  });

  it("uses deterministic slot keys to deduplicate jobs per interval", () => {
    const { computeSlotKey } = messagingJobsTestables;
    const a = computeSlotKey(new Date("2025-05-01T10:00:15Z"), 60_000);
    const b = computeSlotKey(new Date("2025-05-01T10:00:45Z"), 60_000);
    const c = computeSlotKey(new Date("2025-05-01T10:01:01Z"), 60_000);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it("keeps local-sync work out of the email automation cron scope", async () => {
    const { EMAIL_CRON_JOB_TYPES, runMessagingCronTickWithRuntime } =
      messagingJobsTestables;
    const processJobQueue = vi.fn(async () => ({
      processed: 0,
      completed: 0,
      failed: 0,
      retried: 0,
      skipped: 0,
      details: [],
    }));
    const runtime = {
      enqueueJob: vi.fn(async ({ type }: { type: string }) => ({
        deduped: false,
        job: {
          id: `job-${type}`,
        },
      })),
      processJobQueue,
      runScheduledEmailDispatchCycle: vi.fn(),
      runInboxAutomationSweepForUser: vi.fn(),
      processInboxMessageAutomation: vi.fn(),
      forwardInboxMessageForUser: vi.fn(),
      isMessagingLocalSyncServerEnabled: vi.fn(() => true),
      getMessagingLocalSyncPreference: vi.fn(async () => true),
      listMessagingMailboxLocalSyncStates: vi.fn(),
      syncMessagingMailboxToLocal: vi.fn(),
      syncMessagingMailboxesToLocal: vi.fn(),
      purgeMessagingLocalSyncData: vi.fn(),
      findInboxAutomationCandidates: vi.fn(async () => []),
      findEnabledLocalSyncUsers: vi.fn(async () => ["tenant-a"]),
      findLocalSyncStatesForUsers: vi.fn(async () => []),
      findUsersWithLocalSyncData: vi.fn(async () => []),
      findLocalSyncSettings: vi.fn(async () => []),
    };

    const result = await runMessagingCronTickWithRuntime(
      new Date("2026-03-31T09:20:00.000Z"),
      runtime as never,
      "email",
    );

    expect(result.scope).toBe("email");
    expect(result.scheduled.localSync).toBeUndefined();
    expect(runtime.findEnabledLocalSyncUsers).not.toHaveBeenCalled();
    expect(processJobQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        maxJobs: 25,
        allowedTypes: EMAIL_CRON_JOB_TYPES,
      }),
    );
  });

  it("schedules one inbox automation sweep per tenant with something enabled", async () => {
    const { scheduleMessagingCronTickWithRuntime } = messagingJobsTestables;
    const enqueueJob = vi.fn(async ({ type }: { type: string }) => ({
      deduped: false,
      job: {
        id: `job-${type}`,
      },
    }));
    const runtime = {
      enqueueJob,
      processJobQueue: vi.fn(),
      runScheduledEmailDispatchCycle: vi.fn(),
      runInboxAutomationSweepForUser: vi.fn(),
      processInboxMessageAutomation: vi.fn(),
      forwardInboxMessageForUser: vi.fn(),
      isMessagingLocalSyncServerEnabled: vi.fn(() => true),
      getMessagingLocalSyncPreference: vi.fn(async () => true),
      listMessagingMailboxLocalSyncStates: vi.fn(),
      syncMessagingMailboxToLocal: vi.fn(),
      syncMessagingMailboxesToLocal: vi.fn(),
      purgeMessagingLocalSyncData: vi.fn(),
      findInboxAutomationCandidates: vi.fn(async () => [
        candidate({ userId: "tenant-forward", autoForwardActive: true }),
        candidate({ userId: "tenant-rules", hasRules: true }),
        candidate({ userId: "tenant-idle" }),
      ]),
      findEnabledLocalSyncUsers: vi.fn(async () => []),
      findLocalSyncStatesForUsers: vi.fn(async () => []),
      findUsersWithLocalSyncData: vi.fn(async () => []),
      findLocalSyncSettings: vi.fn(async () => []),
    };

    const result = await scheduleMessagingCronTickWithRuntime(
      new Date("2026-04-30T10:00:00.000Z"),
      runtime as never,
      "email",
    );

    expect(result.scheduled.inboxAutomations).toEqual({
      requested: 2,
      enqueued: 2,
      deduped: 0,
    });
    for (const userId of ["tenant-forward", "tenant-rules"]) {
      expect(enqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "messaging.syncInboxAutomations",
          payload: { userId, bootstrapMode: "skip" },
        }),
      );
    }
    expect(enqueueJob).not.toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ userId: "tenant-idle" }) }),
    );
    expect(enqueueJob).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "messaging.syncInboxAutoForwards" }),
    );
  });

  it("keeps scheduled e-mails running if the automation candidate lookup fails", async () => {
    const { scheduleMessagingCronTickWithRuntime } = messagingJobsTestables;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const enqueueJob = vi.fn(async ({ type }: { type: string }) => ({
      deduped: false,
      job: {
        id: `job-${type}`,
      },
    }));
    const runtime = {
      enqueueJob,
      processJobQueue: vi.fn(),
      runScheduledEmailDispatchCycle: vi.fn(),
      runInboxAutomationSweepForUser: vi.fn(),
      processInboxMessageAutomation: vi.fn(),
      forwardInboxMessageForUser: vi.fn(),
      isMessagingLocalSyncServerEnabled: vi.fn(() => true),
      getMessagingLocalSyncPreference: vi.fn(async () => true),
      listMessagingMailboxLocalSyncStates: vi.fn(),
      syncMessagingMailboxToLocal: vi.fn(),
      syncMessagingMailboxesToLocal: vi.fn(),
      purgeMessagingLocalSyncData: vi.fn(),
      findInboxAutomationCandidates: vi.fn(async () => {
        throw new Error("bad forwarding settings");
      }),
      findEnabledLocalSyncUsers: vi.fn(async () => []),
      findLocalSyncStatesForUsers: vi.fn(async () => []),
      findUsersWithLocalSyncData: vi.fn(async () => []),
      findLocalSyncSettings: vi.fn(async () => []),
    };

    const result = await scheduleMessagingCronTickWithRuntime(
      new Date("2026-04-30T10:05:00.000Z"),
      runtime as never,
      "email",
    );

    expect(result.scheduled.scheduledEmails).toEqual({
      deduped: false,
      jobId: "job-messaging.dispatchScheduledEmails",
    });
    expect(result.scheduled.inboxAutomations).toEqual({
      requested: 0,
      enqueued: 0,
      deduped: 0,
    });
    expect(warnSpy).toHaveBeenCalledWith(
      "[messaging-automation] candidate lookup failed",
      expect.any(Error),
    );
    warnSpy.mockRestore();
  });
});

describe("inbox automation scheduling", () => {
  const {
    shouldScheduleInboxAutomation,
    createMessagingJobHandlers,
    runInboxAutomationsNowWithRuntime,
    INBOX_AUTOMATION_JOB_TYPES,
  } = messagingJobsTestables;
  const now = new Date("2026-12-03T10:00:00Z");

  it("keeps sweeping while a vacation is scheduled, and stops after it ends", () => {
    const vacation = {
      vacationModeEnabled: true,
      vacationStartDate: new Date("2026-12-20T00:00:00Z"),
      vacationEndDate: new Date("2026-12-31T00:00:00Z"),
    };
    expect(shouldScheduleInboxAutomation(candidate(vacation), now)).toBe(true);
    expect(
      shouldScheduleInboxAutomation(
        candidate(vacation),
        new Date("2027-01-02T00:00:00Z"),
      ),
    ).toBe(false);
  });

  it("sweeps for rules or forwarding even without any auto-reply", () => {
    expect(shouldScheduleInboxAutomation(candidate({ hasRules: true }), now)).toBe(true);
    expect(
      shouldScheduleInboxAutomation(candidate({ autoForwardActive: true }), now),
    ).toBe(true);
    expect(shouldScheduleInboxAutomation(candidate(), now)).toBe(false);
  });

  it("routes legacy sweep jobs and per-message jobs to the new engine", async () => {
    const runtime = fakeRuntime();
    const handlers = createMessagingJobHandlers(runtime as never);
    for (const type of [
      "messaging.syncInboxAutoReplies",
      "messaging.syncInboxAutoForwards",
      "messaging.syncInboxAutomations",
    ]) {
      await handlers[type]!({
        job: { type } as never,
        payload: { userId: "tenant", bootstrapMode: "skip" },
      });
    }
    expect(runtime.runInboxAutomationSweepForUser).toHaveBeenCalledTimes(3);

    await handlers["messaging.inboxMessageAutomation"]!({
      job: { type: "messaging.inboxMessageAutomation" } as never,
      payload: { userId: "tenant", mailbox: "inbox", uidValidity: 7, uid: 42 },
    });
    expect(runtime.processInboxMessageAutomation).toHaveBeenCalledWith({
      userId: "tenant",
      mailbox: "inbox",
      uidValidity: 7,
      uid: 42,
    });
  });

  it("runs the sweep and its message jobs at once when the app sees new mail", async () => {
    const runtime = fakeRuntime();
    const result = await runInboxAutomationsNowWithRuntime(
      { userId: "tenant", now },
      runtime as never,
    );
    expect(result.deduped).toBe(false);
    expect(runtime.enqueueJob).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "messaging.syncInboxAutomations",
        dedupeKey: expect.stringMatching(/^tenant:now:/),
      }),
    );
    expect(runtime.processJobQueue).toHaveBeenCalledWith(
      expect.objectContaining({ allowedTypes: INBOX_AUTOMATION_JOB_TYPES }),
    );
  });

  it("does not run again when a sweep was just triggered", async () => {
    const runtime = fakeRuntime({
      enqueueJob: vi.fn(async () => ({ deduped: true, job: { id: "job-1" } })),
    });
    const result = await runInboxAutomationsNowWithRuntime(
      { userId: "tenant", now },
      runtime as never,
    );
    expect(result.deduped).toBe(true);
    expect(runtime.processJobQueue).not.toHaveBeenCalled();
  });
});

describe("auto reply selection helpers", () => {
  const { selectAutoReplyCandidates, computeAutoReplyStartUid } = messagingTestables;

  const inboxSample = (uid: number): MailboxListItem => ({
    uid,
    messageId: `mid-${uid}`,
    subject: `Message ${uid}`,
    from: "sender@example.com",
    to: ["owner@example.com"],
    date: new Date().toISOString(),
    seen: false,
    hasAttachments: false,
  });

  it("skips historical messages during bootstrap when asked", () => {
    const result = selectAutoReplyCandidates(
      [inboxSample(5), inboxSample(6)],
      0,
      "skip",
    );
    expect(result.candidates).toHaveLength(0);
    expect(result.bootstrapped).toBe(true);
    expect(result.highestUid).toBe(6);
  });

  it("only returns messages newer than the stored cursor", () => {
    const result = selectAutoReplyCandidates(
      [inboxSample(7), inboxSample(9)],
      7,
      "process",
    );
    expect(result.candidates.map((item) => item.uid)).toEqual([9]);
    expect(result.bootstrapped).toBe(false);
  });

  it("backfills at most the requested bootstrap window", () => {
    const start = computeAutoReplyStartUid({
      lastSeenUid: 0,
      nextUid: 501,
      maxBootstrapWindow: 120,
    });
    expect(start).toBe(380);
  });

  it("jumps directly to the next UID when a cursor already exists", () => {
    const start = computeAutoReplyStartUid({
      lastSeenUid: 42,
      nextUid: 200,
      maxBootstrapWindow: 120,
    });
    expect(start).toBe(43);
  });
});
