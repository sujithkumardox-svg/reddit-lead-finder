import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GeminiQualificationQueueRow } from "@/types/gemini-qualification-queue";
import type { Phase7ProcessingRow } from "@/types/reddit-phase7-processing";
import type { ScanJobRow } from "@/types/scan-jobs";
import type { ScrapedRedditPostRow } from "@/types/scraped-reddit-posts";

const {
  listEligibleScrapedRedditPosts,
  getPhase7ProcessingRecord,
  getQualificationQueueRecordForProject,
  hasPersistedLeadForProject,
} = vi.hoisted(() => ({
  listEligibleScrapedRedditPosts: vi.fn(),
  getPhase7ProcessingRecord: vi.fn(),
  getQualificationQueueRecordForProject: vi.fn(),
  hasPersistedLeadForProject: vi.fn(),
}));

vi.mock("@/services/scraped-reddit-posts", () => ({
  listEligibleScrapedRedditPosts,
}));

vi.mock("@/services/reddit-phase7-processing", () => ({
  getPhase7ProcessingRecord,
}));

vi.mock("@/services/gemini-qualification-queue", async () => {
  const actual = await vi.importActual<typeof import("@/services/gemini-qualification-queue")>(
    "@/services/gemini-qualification-queue",
  );
  return {
    ...actual,
    getQualificationQueueRecordForProject,
  };
});

vi.mock("@/services/reddit-leads", () => ({
  hasPersistedLeadForProject,
}));

vi.mock("@/lib/supabase/worker-client", () => ({
  runWithWorkerSupabaseClient: vi.fn(async (_client: unknown, fn: () => Promise<unknown>) => fn()),
}));

import { initialScanHasDurableE2ESuccess } from "@/services/scan-job-e2e-verification";

function job(overrides: Partial<ScanJobRow> = {}): ScanJobRow {
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "succeeded",
    searchTime: "week",
    searchSort: "relevance",
    keywordTerms: [],
    intentTerms: [],
    painTerms: [],
    searchTerms: [],
    maxChargeUsd: 0.4,
    scheduledFor: null,
    initiatedAt: "2026-12-24T10:20:00.000Z",
    acceptedAt: "2026-12-24T10:20:00.000Z",
    actorStartRequestedAt: "2026-12-24T10:20:01.000Z",
    actorStartedAt: "2026-12-24T10:20:02.000Z",
    completedAt: "2026-12-24T10:45:00.000Z",
    attemptCount: 1,
    maxAttempts: 2,
    nextAttemptAt: "2026-12-24T10:20:00.000Z",
    attemptHistory: [],
    apifyRunId: "run-1",
    apifyDatasetId: "dataset-1",
    actorStatus: "SUCCEEDED",
    datasetOffset: 1,
    datasetItemsSeen: 1,
    postsPersisted: 1,
    heldPostCount: 0,
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    lastError: null,
    customerMessage: null,
    createdAt: "2026-12-24T10:20:00.000Z",
    updatedAt: "2026-12-24T10:45:00.000Z",
    ...overrides,
  };
}

function post(): ScrapedRedditPostRow {
  return {
    id: "raw-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    redditPostId: "t3_abc",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    author: "user",
    authorId: "t2_user",
    url: "https://reddit.com/x",
    permalink: "https://reddit.com/x",
    score: 3,
    numComments: 1,
    itemCreatedAt: "2026-12-22T10:00:00.000Z",
    processingHoldReason: null,
    firstScanJobId: "job-1",
    lastScanJobId: "job-1",
    firstSeenAt: "2026-12-24T10:20:00.000Z",
    lastSeenAt: "2026-12-24T10:20:00.000Z",
    createdAt: "2026-12-24T10:20:00.000Z",
    updatedAt: "2026-12-24T10:20:00.000Z",
  };
}

function phase7(overrides: Partial<Phase7ProcessingRow> = {}): Phase7ProcessingRow {
  return {
    id: "phase7-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    status: "completed",
    outcome: "not_a_lead",
    attemptCount: 1,
    processingStartedAt: "2026-12-24T11:00:00.000Z",
    lastError: null,
    lastErrorAt: null,
    createdAt: "2026-12-24T11:00:00.000Z",
    updatedAt: "2026-12-24T11:00:00.000Z",
    ...overrides,
  };
}

function queue(overrides: Partial<GeminiQualificationQueueRow> = {}): GeminiQualificationQueueRow {
  return {
    id: "queue-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    matchedText: "Need a tool",
    author: "user",
    authorId: "t2_user",
    permalink: "https://reddit.com/x",
    redditScore: 3,
    numComments: 1,
    itemCreatedAt: "2026-12-22T10:00:00.000Z",
    matchedTerms: null,
    numericalScore: null,
    diversityBonus: null,
    finalScore: null,
    qualificationReason: null,
    status: "completed",
    processingStartedAt: null,
    attemptCount: 1,
    errorMessage: null,
    geminiCallAttemptedAt: "2026-12-24T11:10:00.000Z",
    aiQualified: false,
    aiScore: 3,
    aiMatchType: "none",
    aiLeadSummary: null,
    aiMatchReason: null,
    aiPossibleCompetitor: null,
    aiPossibleCompetitorReason: null,
    aiProvider: "google",
    aiModel: "gemini",
    createdAt: "2026-12-24T11:00:00.000Z",
    updatedAt: "2026-12-24T11:10:00.000Z",
    ...overrides,
  };
}

describe("initialScanHasDurableE2ESuccess", () => {
  beforeEach(() => {
    listEligibleScrapedRedditPosts.mockReset();
    getPhase7ProcessingRecord.mockReset();
    getQualificationQueueRecordForProject.mockReset();
    hasPersistedLeadForProject.mockReset();

    listEligibleScrapedRedditPosts.mockResolvedValue([post()]);
    getPhase7ProcessingRecord.mockResolvedValue(phase7());
    getQualificationQueueRecordForProject.mockResolvedValue(queue());
    hasPersistedLeadForProject.mockResolvedValue(true);
  });

  it("does not treat historical succeeded status alone as durable E2E success", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(null);

    await expect(initialScanHasDurableE2ESuccess({} as never, job())).resolves.toBe(false);
  });

  it("rejects a historical succeeded job when Phase 7 is incomplete", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(null);

    await expect(initialScanHasDurableE2ESuccess({} as never, job())).resolves.toBe(false);
  });

  it("rejects a historical succeeded job when Phase 9 is incomplete", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({ status: "pending", aiScore: null, aiQualified: null }),
    );

    await expect(initialScanHasDurableE2ESuccess({} as never, job())).resolves.toBe(false);
  });

  it("rejects a historical succeeded job when a qualified lead is not persisted", async () => {
    getPhase7ProcessingRecord.mockResolvedValue(phase7({ outcome: "lead" }));
    getQualificationQueueRecordForProject.mockResolvedValue(
      queue({ aiQualified: true, aiScore: 8 }),
    );
    hasPersistedLeadForProject.mockResolvedValue(false);

    await expect(initialScanHasDurableE2ESuccess({} as never, job())).resolves.toBe(false);
  });

  it("permits daily activation when durable E2E state is complete", async () => {
    await expect(initialScanHasDurableE2ESuccess({} as never, job())).resolves.toBe(true);
    expect(listEligibleScrapedRedditPosts).toHaveBeenCalledWith({} as never, {
      projectId: "project-1",
      userId: "user-1",
    });
  });

  it("fails closed when a durable lookup throws", async () => {
    getPhase7ProcessingRecord.mockRejectedValue(new Error("phase 7 lookup failed"));

    await expect(initialScanHasDurableE2ESuccess({} as never, job())).rejects.toThrow(
      /phase 7 lookup failed/,
    );
  });
});
