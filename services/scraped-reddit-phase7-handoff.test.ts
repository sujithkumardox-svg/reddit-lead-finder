import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/scraped-reddit-posts", () => ({
  ELIGIBLE_SCRAPED_POST_PAGE_SIZE: 100,
  listEligibleScrapedRedditPosts: vi.fn(),
  listEligibleScrapedRedditPostsPage: vi.fn(),
  mapScrapedRedditPostToRedditPostItem: vi.fn((post: { redditItemId: string }) => ({
    id: post.redditItemId,
    type: "post",
    subreddit: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    author: "user",
    authorId: "t2_user",
    url: "https://reddit.com/x",
    permalink: "https://reddit.com/x",
    score: 3,
    numComments: 1,
    createdAt: "2026-12-22T10:00:00.000Z",
  })),
}));

vi.mock("@/services/projects", () => ({
  getProjectScanData: vi.fn(),
}));

vi.mock("@/services/reddit-scan-matching-handler", () => ({
  buildPhase7ProjectContext: vi.fn(() => ({
    description: "Lead finder",
    keywords: ["leads"],
    intentPhrases: ["looking for"],
    painPhrases: ["manual"],
    competitors: ["Syften"],
  })),
}));

vi.mock("@/services/reddit-phase7-relevance-filter", () => ({
  runPhase7RelevanceFilter: vi.fn(),
}));

vi.mock("@/services/reddit-phase7-processing", () => ({
  getPhase7ProcessingRecord: vi.fn(),
}));

vi.mock("@/services/gemini-qualification-queue", async () => {
  const actual = await vi.importActual<typeof import("@/services/gemini-qualification-queue")>(
    "@/services/gemini-qualification-queue",
  );
  return {
    ...actual,
    hasQueuedRedditItemForProject: vi.fn(),
    getQualificationQueueRecordForProject: vi.fn(),
  };
});

vi.mock("@/services/gemini-qualification-worker", () => ({
  runGeminiQualificationWorker: vi.fn(),
}));

vi.mock("@/lib/supabase/worker-client", () => ({
  runWithWorkerSupabaseClient: vi.fn(async (_client: unknown, fn: () => Promise<unknown>) => fn()),
}));

import {
  AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE,
  getQualificationQueueRecordForProject,
  hasQueuedRedditItemForProject,
} from "@/services/gemini-qualification-queue";
import { runGeminiQualificationWorker } from "@/services/gemini-qualification-worker";
import { getProjectScanData } from "@/services/projects";
import { getPhase7ProcessingRecord } from "@/services/reddit-phase7-processing";
import { runPhase7RelevanceFilter } from "@/services/reddit-phase7-relevance-filter";
import {
  listEligibleScrapedRedditPosts,
  listEligibleScrapedRedditPostsPage,
} from "@/services/scraped-reddit-posts";
import {
  handoffEligibleScrapedPostsToPhase7,
  recoverPendingScrapedPostHandoffs,
  ScrapedRedditPhase7HandoffError,
} from "@/services/scraped-reddit-phase7-handoff";

const mockedList = vi.mocked(listEligibleScrapedRedditPosts);
const mockedPage = vi.mocked(listEligibleScrapedRedditPostsPage);
const mockedProject = vi.mocked(getProjectScanData);
const mockedPhase7 = vi.mocked(runPhase7RelevanceFilter);
const mockedRecord = vi.mocked(getPhase7ProcessingRecord);
const mockedQueued = vi.mocked(hasQueuedRedditItemForProject);
const mockedQueueRecord = vi.mocked(getQualificationQueueRecordForProject);
const mockedPhase9 = vi.mocked(runGeminiQualificationWorker);

function eligiblePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "raw-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    redditPostId: "t3_abc",
    itemType: "post" as const,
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
    firstSeenAt: "2026-12-24T06:00:00.000Z",
    lastSeenAt: "2026-12-24T06:00:00.000Z",
    createdAt: "2026-12-24T06:00:00.000Z",
    updatedAt: "2026-12-24T06:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  mockedList.mockReset();
  mockedPage.mockReset();
  mockedProject.mockReset();
  mockedPhase7.mockReset();
  mockedRecord.mockReset();
  mockedQueued.mockReset();
  mockedQueueRecord.mockReset();
  mockedPhase9.mockReset();

  mockedProject.mockResolvedValue({
    id: "project-1",
    isActive: true,
    description: "Lead finder",
    keywords: ["leads"],
    hiddenKeywords: [],
    intentPhrases: ["looking for"],
    painPhrases: ["manual"],
    competitors: ["Syften"],
    subreddits: [],
  });
  mockedList.mockResolvedValue([eligiblePost()]);
  mockedPage.mockImplementation(async () => ({
    posts: await mockedList({} as never, {}),
    nextCursor: null,
  }));
  mockedPhase7.mockResolvedValue(undefined);
  mockedRecord.mockResolvedValue({
    id: "phase7-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    status: "completed",
    outcome: "not_a_lead",
    attemptCount: 1,
    processingStartedAt: "2026-12-24T06:00:00.000Z",
    lastError: null,
    lastErrorAt: null,
    createdAt: "2026-12-24T06:00:00.000Z",
    updatedAt: "2026-12-24T06:00:00.000Z",
  });
  mockedQueued.mockResolvedValue(true);
  mockedQueueRecord.mockResolvedValue({
    id: "queue-1",
    projectId: "project-1",
    userId: "user-1",
    redditItemId: "t3_abc",
    itemType: "post",
    parentPostId: null,
    subreddit: "SaaS",
    title: "Need a tool",
    body: "Recommendations?",
    matchedText: "Need a tool\n\nRecommendations?",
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
    geminiCallAttemptedAt: "2026-12-24T06:00:00.000Z",
    aiQualified: false,
    aiScore: 3,
    aiMatchType: "none",
    aiLeadSummary: null,
    aiMatchReason: null,
    aiPossibleCompetitor: null,
    aiPossibleCompetitorReason: null,
    aiProvider: "google",
    aiModel: "gemini",
    createdAt: "2026-12-24T06:00:00.000Z",
    updatedAt: "2026-12-24T06:00:00.000Z",
  });
  mockedPhase9.mockResolvedValue({
    processed: 0,
    qualified: 0,
    failed: 0,
    geminiCallsPerformed: 0,
    geminiDuplicateSkips: 0,
    geminiErrors: 0,
    strong8to10: 0,
    partial6to7: 0,
    notQualified0to5: 0,
    leadsPersisted: 0,
    persistFailed: 0,
  });
});

describe("handoffEligibleScrapedPostsToPhase7", () => {
  it("sends eligible persisted posts through the existing Phase 7 entry point", async () => {
    const result = await handoffEligibleScrapedPostsToPhase7({} as never, {
      userId: "user-1",
      projectId: "project-1",
    });

    expect(mockedList).toHaveBeenCalledWith({} as never, {
      projectId: "project-1",
      userId: "user-1",
    });
    expect(mockedPhase7).toHaveBeenCalledTimes(1);
    expect(mockedPhase7.mock.calls[0][0]).toBe("user-1");
    expect(mockedPhase7.mock.calls[0][1]).toBe("project-1");
    expect(mockedPhase7.mock.calls[0][3]).toEqual([
      expect.objectContaining({ id: "t3_abc" }),
    ]);
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
    expect(result).toEqual({ eligibleCount: 1, handedOffCount: 1 });
  });

  it("reuses existing Phase 7 dedup so a duplicate raw post does not need a new durable miss", async () => {
    mockedRecord.mockResolvedValue({
      id: "phase7-1",
      projectId: "project-1",
      userId: "user-1",
      redditItemId: "t3_abc",
      status: "completed",
      outcome: "not_a_lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });

    await expect(
      handoffEligibleScrapedPostsToPhase7({} as never, {
        userId: "user-1",
        projectId: "project-1",
      }),
    ).resolves.toEqual({ eligibleCount: 1, handedOffCount: 1 });
    expect(mockedPhase7).toHaveBeenCalledTimes(1);
  });

  it("does not send held posts because listing already excludes them", async () => {
    mockedList.mockResolvedValue([]);

    await handoffEligibleScrapedPostsToPhase7({} as never, {
      userId: "user-1",
      projectId: "project-1",
    });

    expect(mockedPhase7).toHaveBeenCalledWith(
      "user-1",
      "project-1",
      expect.any(Object),
      [],
    );
  });

  it("does not treat handoff as complete unless the Phase 7 row was saved", async () => {
    mockedRecord.mockResolvedValue(null);

    await expect(
      handoffEligibleScrapedPostsToPhase7({} as never, {
        userId: "user-1",
        projectId: "project-1",
      }),
    ).rejects.toBeInstanceOf(ScrapedRedditPhase7HandoffError);
    expect(mockedPhase9).not.toHaveBeenCalled();
  });

  it("requires a durable Phase 9 queue row before a LEAD handoff is complete", async () => {
    mockedRecord.mockResolvedValue({
      id: "phase7-1",
      projectId: "project-1",
      userId: "user-1",
      redditItemId: "t3_abc",
      status: "completed",
      outcome: "lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });
    mockedQueued.mockResolvedValue(false);

    await expect(
      handoffEligibleScrapedPostsToPhase7({} as never, {
        userId: "user-1",
        projectId: "project-1",
      }),
    ).rejects.toThrow(/Phase 9 queue handoff/);
  });

  it("keeps project isolation by loading only that project's eligible posts", async () => {
    mockedProject.mockResolvedValue({
      id: "project-2",
      isActive: true,
      description: "Lead finder",
      keywords: ["leads"],
      hiddenKeywords: [],
      intentPhrases: ["looking for"],
      painPhrases: ["manual"],
      competitors: ["Syften"],
      subreddits: [],
    });
    mockedList.mockResolvedValue([
      eligiblePost({ projectId: "project-2", userId: "user-2" }),
    ]);
    mockedRecord.mockResolvedValue({
      id: "phase7-2",
      projectId: "project-2",
      userId: "user-2",
      redditItemId: "t3_abc",
      status: "completed",
      outcome: "not_a_lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });

    await handoffEligibleScrapedPostsToPhase7({} as never, {
      userId: "user-2",
      projectId: "project-2",
    });

    expect(mockedProject).toHaveBeenCalledWith("user-2", "project-2");
    expect(mockedList).toHaveBeenCalledWith({} as never, {
      projectId: "project-2",
      userId: "user-2",
    });
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-2" });
  });

  it("does not process another project's posts during project-scoped handoff", async () => {
    mockedList.mockResolvedValue([
      eligiblePost({ projectId: "project-1", userId: "user-1", redditItemId: "t3_abc" }),
    ]);

    await handoffEligibleScrapedPostsToPhase7({} as never, {
      userId: "user-1",
      projectId: "project-1",
    });

    expect(mockedList).toHaveBeenCalledWith({} as never, {
      projectId: "project-1",
      userId: "user-1",
    });
    expect(mockedPhase7.mock.calls[0][1]).toBe("project-1");
    expect(mockedPhase7.mock.calls[0][3]).toEqual([
      expect.objectContaining({ id: "t3_abc" }),
    ]);
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
    expect(mockedPhase9).not.toHaveBeenCalledWith({ projectId: "project-2" });
  });
});

describe("recoverPendingScrapedPostHandoffs", () => {
  it("re-enters the existing Phase 7 path for eligible posts after an interrupted handoff", async () => {
    mockedList.mockResolvedValue([
      eligiblePost(),
      eligiblePost({
        id: "raw-2",
        projectId: "project-2",
        userId: "user-2",
        redditItemId: "t3_def",
        redditPostId: "t3_def",
      }),
    ]);
    mockedProject.mockImplementation(async (userId, projectId) => ({
      id: projectId,
      isActive: true,
      description: "Lead finder",
      keywords: ["leads"],
      hiddenKeywords: [],
      intentPhrases: ["looking for"],
      painPhrases: ["manual"],
      competitors: ["Syften"],
      subreddits: [],
    }));
    mockedRecord.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    mockedPhase7.mockImplementation(async () => {
      mockedRecord.mockResolvedValue({
        id: "phase7-recovered",
        projectId: "project-1",
        userId: "user-1",
        redditItemId: "t3_abc",
        status: "completed",
        outcome: "not_a_lead",
        attemptCount: 1,
        processingStartedAt: "2026-12-24T06:00:00.000Z",
        lastError: null,
        lastErrorAt: null,
        createdAt: "2026-12-24T06:00:00.000Z",
        updatedAt: "2026-12-24T06:00:00.000Z",
      });
    });

    const recovered = await recoverPendingScrapedPostHandoffs({} as never);

    expect(recovered).toBe(2);
    expect(mockedPhase7).toHaveBeenCalledTimes(2);
    expect(mockedPhase9).toHaveBeenCalledTimes(2);
  });

  it("recovers a non-terminal Phase 7 processing record", async () => {
    mockedRecord.mockResolvedValue({
      id: "phase7-1",
      projectId: "project-1",
      userId: "user-1",
      redditItemId: "t3_abc",
      status: "processing",
      outcome: null,
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });
    mockedPhase7.mockImplementation(async () => {
      mockedRecord.mockResolvedValue({
        id: "phase7-1",
        projectId: "project-1",
        userId: "user-1",
        redditItemId: "t3_abc",
        status: "completed",
        outcome: "not_a_lead",
        attemptCount: 2,
        processingStartedAt: "2026-12-24T06:00:00.000Z",
        lastError: null,
        lastErrorAt: null,
        createdAt: "2026-12-24T06:00:00.000Z",
        updatedAt: "2026-12-24T06:00:00.000Z",
      });
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedPhase7).toHaveBeenCalledTimes(1);
    expect(mockedPhase7.mock.calls[0][1]).toBe("project-1");
  });

  it("does not recover posts that already have a completed Phase 7 handoff", async () => {
    mockedRecord.mockResolvedValue({
      id: "phase7-1",
      projectId: "project-1",
      userId: "user-1",
      redditItemId: "t3_abc",
      status: "completed",
      outcome: "not_a_lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(0);
    expect(mockedPhase7).not.toHaveBeenCalled();
  });

  it("recovers unfinished historical Phase 7 work without depending on scan-job status", async () => {
    mockedRecord.mockResolvedValue(null);
    mockedPhase7.mockImplementation(async () => {
      mockedRecord.mockResolvedValue({
        id: "phase7-historical",
        projectId: "project-1",
        userId: "user-1",
        redditItemId: "t3_abc",
        status: "completed",
        outcome: "not_a_lead",
        attemptCount: 1,
        processingStartedAt: "2026-12-24T06:00:00.000Z",
        lastError: null,
        lastErrorAt: null,
        createdAt: "2026-12-24T06:00:00.000Z",
        updatedAt: "2026-12-24T06:00:00.000Z",
      });
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedPhase7).toHaveBeenCalledTimes(1);
    expect(mockedPhase7.mock.calls[0][1]).toBe("project-1");
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
  });

  it("recovers unfinished historical Phase 9 work while preserving the completed Phase 7 lead", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "pending",
      aiScore: null,
      aiQualified: null,
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedRecord).toHaveBeenCalledWith("project-1", "t3_abc");
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
  });

  it("does not repeat completed historical AI processing on a later recovery pass", async () => {
    mockedRecord.mockResolvedValue({
      id: "phase7-1",
      projectId: "project-1",
      userId: "user-1",
      redditItemId: "t3_abc",
      status: "completed",
      outcome: "lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "completed",
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(0);
    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(0);
    expect(mockedPhase7).not.toHaveBeenCalled();
    expect(mockedPhase9).not.toHaveBeenCalled();
  });

  it("continues recovery across every eligible page instead of stopping at 100 posts", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      eligiblePost({
        id: `raw-${index + 1}`,
        redditItemId: `t3_${index + 1}`,
        redditPostId: `t3_${index + 1}`,
        firstSeenAt: "2026-12-24T06:00:00.000Z",
      }),
    );
    const secondPage = [
      eligiblePost({
        id: "raw-101",
        redditItemId: "t3_101",
        redditPostId: "t3_101",
        firstSeenAt: "2026-12-24T06:01:00.000Z",
      }),
    ];

    mockedPage
      .mockResolvedValueOnce({
        posts: firstPage,
        nextCursor: { firstSeenAt: "2026-12-24T06:00:00.000Z", id: "raw-100" },
      })
      .mockResolvedValueOnce({
        posts: secondPage,
        nextCursor: null,
      });
    mockedList.mockResolvedValue([...firstPage, ...secondPage]);
    mockedRecord.mockResolvedValue(null);
    mockedPhase7.mockImplementation(async () => {
      mockedRecord.mockResolvedValue({
        id: "phase7-recovered",
        projectId: "project-1",
        userId: "user-1",
        redditItemId: "t3_101",
        status: "completed",
        outcome: "not_a_lead",
        attemptCount: 1,
        processingStartedAt: "2026-12-24T06:00:00.000Z",
        lastError: null,
        lastErrorAt: null,
        createdAt: "2026-12-24T06:00:00.000Z",
        updatedAt: "2026-12-24T06:00:00.000Z",
      });
    });

    const recovered = await recoverPendingScrapedPostHandoffs({} as never);

    expect(mockedPage).toHaveBeenCalledTimes(2);
    expect(mockedPage).toHaveBeenNthCalledWith(1, {} as never, {
      cursor: null,
      pageSize: 100,
    });
    expect(mockedPage).toHaveBeenNthCalledWith(2, {} as never, {
      cursor: { firstSeenAt: "2026-12-24T06:00:00.000Z", id: "raw-100" },
      pageSize: 100,
    });
    expect(recovered).toBe(1);
    expect(mockedPhase7).toHaveBeenCalledTimes(1);
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
  });

  it("does not report recovery success when a later page fails to load", async () => {
    mockedPage
      .mockResolvedValueOnce({
        posts: [eligiblePost()],
        nextCursor: { firstSeenAt: "2026-12-24T06:00:00.000Z", id: "raw-1" },
      })
      .mockRejectedValueOnce(new Error("eligible post page unavailable"));

    await expect(recoverPendingScrapedPostHandoffs({} as never)).rejects.toThrow(
      /eligible post page unavailable/,
    );
    expect(mockedPhase7).not.toHaveBeenCalled();
  });

  function completedLeadRecord() {
    mockedRecord.mockResolvedValue({
      id: "phase7-1",
      projectId: "project-1",
      userId: "user-1",
      redditItemId: "t3_abc",
      status: "completed",
      outcome: "lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });
  }

  it("does not recover a lead whose Phase 9 qualification already completed", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "completed",
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(0);
    expect(mockedPhase7).not.toHaveBeenCalled();
    expect(mockedPhase9).not.toHaveBeenCalled();
  });

  it("recovers a lead whose existing queue row is still pending", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "pending",
      aiScore: null,
    });
    mockedPhase7.mockImplementation(async () => {
      mockedRecord.mockResolvedValue({
        id: "phase7-1",
        projectId: "project-1",
        userId: "user-1",
        redditItemId: "t3_abc",
        status: "completed",
        outcome: "lead",
        attemptCount: 1,
        processingStartedAt: "2026-12-24T06:00:00.000Z",
        lastError: null,
        lastErrorAt: null,
        createdAt: "2026-12-24T06:00:00.000Z",
        updatedAt: "2026-12-24T06:00:00.000Z",
      });
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedPhase7).toHaveBeenCalledTimes(1);
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
    expect(mockedQueueRecord).toHaveBeenCalledWith("project-1", "t3_abc");
  });

  it("does not treat queue-row existence alone as successful Phase 9 completion", async () => {
    completedLeadRecord();
    mockedQueued.mockResolvedValue(true);
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "pending",
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedPhase9).toHaveBeenCalledTimes(1);
  });

  it("recovers retryable failed queue records through the existing Phase 9 worker", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "failed",
      attemptCount: 1,
      errorMessage: "Gemini request timed out",
      aiScore: null,
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
  });

  it("recovers stale processing queue records", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "processing",
      processingStartedAt: "2020-01-01T00:00:00.000Z",
      attemptCount: 1,
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
  });

  it("does not recover a fresh processing lease or a non-retryable failed row", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "processing",
      processingStartedAt: new Date().toISOString(),
      attemptCount: 1,
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(0);
    expect(mockedPhase9).not.toHaveBeenCalled();

    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "failed",
      attemptCount: 1,
      errorMessage: AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE,
      aiScore: null,
    });

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(0);
    expect(mockedPhase9).not.toHaveBeenCalled();
  });

  it("keeps Phase 9 recovery project-scoped", async () => {
    mockedPage.mockResolvedValue({
      posts: [
        eligiblePost({
          projectId: "project-2",
          userId: "user-2",
          redditItemId: "t3_other",
        }),
      ],
      nextCursor: null,
    });
    mockedProject.mockResolvedValue({
      id: "project-2",
      isActive: true,
      description: "Lead finder",
      keywords: ["leads"],
      hiddenKeywords: [],
      intentPhrases: ["looking for"],
      painPhrases: ["manual"],
      competitors: ["Syften"],
      subreddits: [],
    });
    mockedRecord.mockResolvedValue({
      id: "phase7-2",
      projectId: "project-2",
      userId: "user-2",
      redditItemId: "t3_other",
      status: "completed",
      outcome: "lead",
      attemptCount: 1,
      processingStartedAt: "2026-12-24T06:00:00.000Z",
      lastError: null,
      lastErrorAt: null,
      createdAt: "2026-12-24T06:00:00.000Z",
      updatedAt: "2026-12-24T06:00:00.000Z",
    });
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-2", "t3_other"))!,
      projectId: "project-2",
      userId: "user-2",
      redditItemId: "t3_other",
      status: "pending",
    });
    mockedList.mockResolvedValue([
      eligiblePost({
        projectId: "project-2",
        userId: "user-2",
        redditItemId: "t3_other",
      }),
    ]);

    await expect(recoverPendingScrapedPostHandoffs({} as never)).resolves.toBe(1);
    expect(mockedQueueRecord).toHaveBeenCalledWith("project-2", "t3_other");
    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-2" });
    expect(mockedPhase9).not.toHaveBeenCalledWith({ projectId: "project-1" });
  });

  it("re-enters the existing project-scoped Phase 9 worker instead of creating duplicate qualification work", async () => {
    completedLeadRecord();
    mockedQueueRecord.mockResolvedValue({
      ...(await mockedQueueRecord("project-1", "t3_abc"))!,
      status: "pending",
    });

    await Promise.all([
      recoverPendingScrapedPostHandoffs({} as never),
      recoverPendingScrapedPostHandoffs({} as never),
    ]);

    expect(mockedPhase9).toHaveBeenCalledWith({ projectId: "project-1" });
    expect(mockedPhase9).not.toHaveBeenCalledWith({ projectId: "project-2" });
    expect(mockedQueueRecord).toHaveBeenCalledWith("project-1", "t3_abc");
    expect(mockedList).toHaveBeenCalledWith({} as never, {
      projectId: "project-1",
      userId: "user-1",
    });
  });
});
