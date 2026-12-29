import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("@/lib/supabase/worker-client", () => ({
  createWorkerSupabaseClient: vi.fn(() => ({ role: "service" })),
}));

vi.mock("@/services/projects", () => ({
  getProjectScanData: vi.fn(),
}));

vi.mock("@/services/sync-logs", () => ({
  getLatestScan: vi.fn(),
  inferScanStage: vi.fn(),
}));

vi.mock("@/services/scan-jobs", async () => {
  const actual = await vi.importActual<typeof import("@/services/scan-jobs")>("@/services/scan-jobs");
  return {
    ...actual,
    createInitialScanJob: vi.fn(),
    getLatestCustomerScanJob: vi.fn(),
    listScanJobsForProject: vi.fn(),
  };
});

vi.mock("@/services/scan-orchestrator", () => ({
  runProjectScan: vi.fn(),
}));

vi.mock("@/services/gemini-qualification-queue", () => ({
  countProjectQueueRowsSince: vi.fn(),
}));

vi.mock("@/services/reddit-leads", () => ({
  countLeadsCreatedSince: vi.fn(),
}));

import { getProjectScanStatusAction, startProjectScanAction } from "@/actions/scans";
import { createClient } from "@/lib/supabase/server";
import { createWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import { countProjectQueueRowsSince } from "@/services/gemini-qualification-queue";
import { getProjectScanData } from "@/services/projects";
import { countLeadsCreatedSince } from "@/services/reddit-leads";
import {
  createInitialScanJob,
  getLatestCustomerScanJob,
  listScanJobsForProject,
} from "@/services/scan-jobs";
import { runProjectScan } from "@/services/scan-orchestrator";
import { getLatestScan, inferScanStage } from "@/services/sync-logs";
import type { ScanJobRow } from "@/types/scan-jobs";

const mockedCreateClient = vi.mocked(createClient);
const mockedWorkerClient = vi.mocked(createWorkerSupabaseClient);
const mockedGetProjectScanData = vi.mocked(getProjectScanData);
const mockedCreateInitial = vi.mocked(createInitialScanJob);
const mockedListJobs = vi.mocked(listScanJobsForProject);
const mockedLatestJob = vi.mocked(getLatestCustomerScanJob);
const mockedRunProjectScan = vi.mocked(runProjectScan);
const mockedGetLatest = vi.mocked(getLatestScan);
const mockedInfer = vi.mocked(inferScanStage);
const mockedCountQueue = vi.mocked(countProjectQueueRowsSince);
const mockedCountLeads = vi.mocked(countLeadsCreatedSince);

function fakeJwt(sub: string, expSeconds = Math.floor(Date.now() / 1000) + 60 * 60): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ sub, exp: expSeconds, role: "authenticated" }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

function mockAuth(input?: {
  user?: { id: string } | null;
  accessToken?: string | null;
  getUser?: ReturnType<typeof vi.fn>;
  getSession?: ReturnType<typeof vi.fn>;
}) {
  const user = input?.user === undefined ? { id: "user-1" } : input.user;
  const accessToken =
    input && "accessToken" in input
      ? input.accessToken
      : user
        ? fakeJwt(user.id)
        : null;
  const getUser =
    input?.getUser ?? vi.fn().mockResolvedValue({ data: { user }, error: null });
  const getSession =
    input?.getSession ??
    vi.fn().mockResolvedValue({
      data: {
        session: accessToken ? { access_token: accessToken, user } : null,
      },
      error: null,
    });
  mockedCreateClient.mockResolvedValue({ auth: { getUser, getSession } } as never);
  return { getUser, getSession, accessToken };
}

function job(overrides: Partial<ScanJobRow> = {}): ScanJobRow {
  return {
    id: "job-1",
    projectId: "project-1",
    userId: "user-1",
    syncLogId: null,
    scanKind: "initial",
    status: "accepted",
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
    actorStartRequestedAt: null,
    actorStartedAt: null,
    completedAt: null,
    attemptCount: 0,
    maxAttempts: 2,
    nextAttemptAt: "2026-12-24T10:20:00.000Z",
    attemptHistory: [],
    apifyRunId: null,
    apifyDatasetId: null,
    actorStatus: null,
    datasetOffset: 0,
    datasetItemsSeen: 0,
    postsPersisted: 0,
    heldPostCount: 0,
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    lastError: null,
    customerMessage: null,
    createdAt: "2026-12-24T10:20:00.000Z",
    updatedAt: "2026-12-24T10:20:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetProjectScanData.mockResolvedValue({
    id: "project-1",
    isActive: true,
    description: "A Reddit lead-generation tool.",
    keywords: [],
    hiddenKeywords: [],
    intentPhrases: [],
    painPhrases: [],
    competitors: [],
    subreddits: [],
  });
  mockedListJobs.mockResolvedValue([]);
  mockedCreateInitial.mockResolvedValue(job());
  mockedLatestJob.mockResolvedValue(null);
  mockedRunProjectScan.mockResolvedValue(undefined);
  mockedCountLeads.mockResolvedValue(0);
});

describe("startProjectScanAction", () => {
  it("creates a durable initial scan job and returns without running the scan pipeline", async () => {
    mockAuth();

    const result = await startProjectScanAction("project-1");

    expect(result).toEqual({ ok: true, syncLogId: "job-1" });
    expect(mockedCreateInitial).toHaveBeenCalledWith(
      { role: "service" },
      { userId: "user-1", projectId: "project-1" },
    );
    expect(mockedRunProjectScan).not.toHaveBeenCalled();
    expect(mockedWorkerClient).toHaveBeenCalled();
  });

  it("returns the existing unfinished job instead of creating a duplicate", async () => {
    mockAuth();
    mockedListJobs.mockResolvedValue([job({ id: "job-running", status: "processing" })]);

    const result = await startProjectScanAction("project-1");

    expect(result).toEqual({ ok: true, syncLogId: "job-running" });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
    expect(mockedRunProjectScan).not.toHaveBeenCalled();
  });

  it("unauthorized user cannot start a scan and no job is created", async () => {
    mockAuth({ user: null });

    const result = await startProjectScanAction("project-1");

    expect(result).toEqual({
      ok: false,
      error: "You must be signed in to start a scan.",
    });
    expect(mockedGetProjectScanData).not.toHaveBeenCalled();
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("another user's project cannot start a scan and no job is created", async () => {
    mockAuth({ user: { id: "user-2" } });
    mockedGetProjectScanData.mockResolvedValueOnce(null);

    const result = await startProjectScanAction("project-1");

    expect(result).toEqual({ ok: false, error: "Project not found." });
    expect(mockedGetProjectScanData).toHaveBeenCalledWith("user-2", "project-1");
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("does not start a scan when the access token subject does not match the verified user", async () => {
    mockAuth({ user: { id: "user-1" }, accessToken: fakeJwt("user-2") });

    const result = await startProjectScanAction("project-1");

    expect(result).toEqual({
      ok: false,
      error: "You must be signed in to start a scan.",
    });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("does not retry a permanent auth failure when starting a scan", async () => {
    const getUser = vi.fn().mockResolvedValue({
      data: { user: null },
      error: { status: 401, code: "bad_jwt", message: "invalid JWT" },
    });
    mockAuth({ getUser });

    const result = await startProjectScanAction("project-1");

    expect(getUser).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ok: false,
      error: "You must be signed in to start a scan.",
    });
    expect(mockedCreateInitial).not.toHaveBeenCalled();
  });

  it("retries a transient auth 429 once when starting a scan, then creates the durable job", async () => {
    vi.useFakeTimers();
    const getUser = vi
      .fn()
      .mockResolvedValueOnce({
        data: { user: null },
        error: {
          status: 429,
          code: "over_request_rate_limit",
          message: "Request rate limit reached",
        },
      })
      .mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });
    const { getSession } = mockAuth({ getUser });

    const pending = startProjectScanAction("project-1");
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(getUser).toHaveBeenCalledTimes(2);
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, syncLogId: "job-1" });
    expect(mockedCreateInitial).toHaveBeenCalled();
    expect(mockedRunProjectScan).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("getProjectScanStatusAction", () => {
  it("maps an accepted durable job to scanning", async () => {
    mockAuth();
    mockedLatestJob.mockResolvedValueOnce(job({ status: "accepted" }));

    const result = await getProjectScanStatusAction("project-1");

    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({
        stage: "scanning",
        dashboardPath: null,
      }),
    });
  });

  it("maps a processing durable job to scoring", async () => {
    mockAuth();
    mockedLatestJob.mockResolvedValueOnce(job({ status: "processing" }));

    const result = await getProjectScanStatusAction("project-1");

    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({ stage: "scoring", dashboardPath: null }),
    });
  });

  it("maps a succeeded durable job to completed and includes the dashboard redirect path", async () => {
    mockAuth();
    mockedLatestJob.mockResolvedValueOnce(
      job({ status: "succeeded", completedAt: "2026-12-24T10:45:00.000Z" }),
    );
    mockedCountLeads.mockResolvedValueOnce(3);

    const result = await getProjectScanStatusAction("project-1");

    expect(result).toEqual({
      ok: true,
      data: {
        stage: "completed",
        syncLogId: "job-1",
        leadsFound: 3,
        errorMessage: null,
        dashboardPath: "/projects/project-1/dashboard",
      },
    });
  });

  it("maps a failed durable job to failed and does not redirect", async () => {
    mockAuth();
    mockedLatestJob.mockResolvedValueOnce(
      job({
        status: "failed",
        customerMessage: "The Reddit scan failed. Please try again.",
      }),
    );

    const result = await getProjectScanStatusAction("project-1");

    expect(result).toEqual({
      ok: true,
      data: {
        stage: "failed",
        syncLogId: "job-1",
        leadsFound: 0,
        errorMessage: "The Reddit scan failed. Please try again.",
        dashboardPath: null,
      },
    });
  });

  it("falls back to historical sync_logs when no scan job exists", async () => {
    mockAuth();
    mockedLatestJob.mockResolvedValueOnce(null);
    mockedGetLatest.mockResolvedValueOnce({
      id: "sync-1",
      projectId: "project-1",
      userId: "user-1",
      status: "running",
      leadsFound: 0,
      errorMessage: null,
      startedAt: "2026-08-22T10:00:00.000Z",
      completedAt: null,
      createdAt: "2026-08-22T10:00:00.000Z",
      updatedAt: "2026-08-22T10:00:00.000Z",
    });
    mockedCountQueue.mockResolvedValueOnce(0);
    mockedInfer.mockReturnValueOnce("scanning");

    const result = await getProjectScanStatusAction("project-1");

    expect(mockedGetLatest).toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({ stage: "scanning" }),
    });
  });

  it("rejects status polling for another user's project", async () => {
    mockAuth({ user: { id: "user-2" } });
    mockedGetProjectScanData.mockResolvedValueOnce(null);

    const result = await getProjectScanStatusAction("project-1");

    expect(result).toEqual({ ok: false, error: "Project not found." });
    expect(mockedLatestJob).not.toHaveBeenCalled();
  });

  it("does not call getUser while polling and still scopes the lookup to the token subject", async () => {
    const { getUser, getSession } = mockAuth();

    await getProjectScanStatusAction("project-1");

    expect(getUser).not.toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(mockedGetProjectScanData).toHaveBeenCalledWith("user-1", "project-1");
  });

  it("returns a retryable rate-limit result without marking the project lookup as unauthorized", async () => {
    const getSession = vi.fn().mockResolvedValue({
      data: { session: null },
      error: {
        status: 429,
        code: "over_request_rate_limit",
        message: "Request rate limit reached",
      },
    });
    const { getUser } = mockAuth({ getSession });

    const result = await getProjectScanStatusAction("project-1");

    expect(getUser).not.toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ok: false,
      error: "Authentication is temporarily rate limited. Please try again.",
      retryable: true,
    });
    expect(mockedGetProjectScanData).not.toHaveBeenCalled();
  });
});
