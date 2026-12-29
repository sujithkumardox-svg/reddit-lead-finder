import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/backend/scan-api-auth", () => ({
  authenticateBackendScanRequest: vi.fn(),
}));

vi.mock("@/lib/backend/scan-api-cors", async () => {
  const actual = await vi.importActual<typeof import("@/lib/backend/scan-api-cors")>(
    "@/lib/backend/scan-api-cors",
  );
  return {
    ...actual,
    decideCorsOrigin: vi.fn(actual.decideCorsOrigin),
  };
});

vi.mock("@/lib/supabase/scan-client", () => ({
  runWithScanAccessToken: vi.fn((_token: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("@/lib/supabase/worker-client", () => ({
  createWorkerSupabaseClient: vi.fn(() => ({ role: "service" })),
}));

vi.mock("@/services/customer-scan-operations", () => ({
  startOwnedProjectScan: vi.fn(),
  getOwnedProjectScanStatus: vi.fn(),
}));

vi.mock("@/services/projects", () => ({
  getProjectScanData: vi.fn(),
}));

import { handleScanApiRequest, scanApiInternalError } from "@/backend/scan-api-handler";
import { authenticateBackendScanRequest } from "@/lib/backend/scan-api-auth";
import { decideCorsOrigin } from "@/lib/backend/scan-api-cors";
import { createWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import {
  getOwnedProjectScanStatus,
  startOwnedProjectScan,
} from "@/services/customer-scan-operations";
import { getProjectScanData } from "@/services/projects";

const mockedAuth = vi.mocked(authenticateBackendScanRequest);
const mockedCors = vi.mocked(decideCorsOrigin);
const mockedStart = vi.mocked(startOwnedProjectScan);
const mockedStatus = vi.mocked(getOwnedProjectScanStatus);
const mockedProject = vi.mocked(getProjectScanData);
const mockedServiceClient = vi.mocked(createWorkerSupabaseClient);

beforeEach(() => {
  vi.clearAllMocks();
  mockedCors.mockReturnValue({ ok: true, origin: "https://app.example.com" });
  mockedAuth.mockResolvedValue({
    ok: true,
    userId: "user-1",
    accessToken: "valid-token",
    userClient: { role: "user" } as never,
  });
  mockedProject.mockResolvedValue({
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
});

describe("standalone scan API handler", () => {
  it("answers OPTIONS preflight for the allowed origin", async () => {
    const result = await handleScanApiRequest({
      method: "OPTIONS",
      url: "/api/projects/project-1/scan/run",
      origin: "https://app.example.com",
    });

    expect(result.status).toBe(204);
    expect(result.headers["Access-Control-Allow-Origin"]).toBe("https://app.example.com");
    expect(result.headers["Access-Control-Allow-Methods"]).toContain("POST");
  });

  it("rejects a disallowed origin", async () => {
    mockedCors.mockReturnValueOnce({
      ok: false,
      status: 403,
      error: "Origin is not allowed.",
    });

    const result = await handleScanApiRequest({
      method: "POST",
      url: "/api/projects/project-1/scan/run",
      origin: "https://evil.example.com",
      authorization: "Bearer valid-token",
    });

    expect(result.status).toBe(403);
    expect(mockedStart).not.toHaveBeenCalled();
  });

  it("returns 401 when the bearer token is missing or invalid", async () => {
    mockedAuth.mockResolvedValueOnce({
      ok: false,
      error: "You must be signed in to start a scan.",
    });

    const result = await handleScanApiRequest({
      method: "POST",
      url: "/api/projects/project-1/scan/run",
      origin: "https://app.example.com",
    });

    expect(result.status).toBe(401);
    expect(mockedStart).not.toHaveBeenCalled();
    expect(mockedServiceClient).not.toHaveBeenCalled();
  });

  it("does not create a service-role client before ownership succeeds", async () => {
    mockedProject.mockResolvedValueOnce(null);

    const result = await handleScanApiRequest({
      method: "POST",
      url: "/api/projects/project-1/scan/run",
      origin: "https://app.example.com",
      authorization: "Bearer valid-token",
    });

    expect(result.status).toBe(404);
    expect(mockedServiceClient).not.toHaveBeenCalled();
    expect(mockedStart).not.toHaveBeenCalled();
  });

  it("starts or reuses a durable job for an authenticated owner", async () => {
    mockedStart.mockResolvedValueOnce({
      ok: true,
      scanJobId: "job-1",
      syncLogId: "job-1",
    });

    const result = await handleScanApiRequest({
      method: "POST",
      url: "/api/projects/project-1/scan/run",
      origin: "https://app.example.com",
      authorization: "Bearer valid-token",
    });

    expect(mockedProject).toHaveBeenCalledWith("user-1", "project-1");
    expect(mockedServiceClient).toHaveBeenCalledTimes(1);
    expect(mockedStart).toHaveBeenCalledWith({
      userId: "user-1",
      projectId: "project-1",
      serviceClient: { role: "service" },
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, scanJobId: "job-1", syncLogId: "job-1" });
  });

  it("returns customer-visible scan status", async () => {
    mockedStatus.mockResolvedValueOnce({
      ok: true,
      data: {
        stage: "needs_investigation",
        jobStatus: "needs_investigation",
        scanKind: "initial",
        scanJobId: "job-1",
        syncLogId: "job-1",
        source: "scan_job",
        leadsFound: 0,
        errorMessage: "This scan needs a closer look before it can continue.",
        dashboardPath: null,
        initiatedAt: "2026-12-24T10:20:00.000Z",
      },
    });

    const result = await handleScanApiRequest({
      method: "GET",
      url: "/api/projects/project-1/scan/status",
      origin: "https://app.example.com",
      authorization: "Bearer valid-token",
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      data: expect.objectContaining({ stage: "needs_investigation" }),
    });
  });

  it("reports process health without exposing secrets", async () => {
    const result = await handleScanApiRequest({
      method: "GET",
      url: "/health",
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, status: "ok" });
    expect(JSON.stringify(result.body)).not.toMatch(/SERVICE_ROLE|token|secret/i);
  });

  it("includes CORS headers on internal 500 responses for allowed origins", async () => {
    process.env.FRONTEND_ORIGIN = "https://app.example.com";
    const result = scanApiInternalError("https://app.example.com");
    delete process.env.FRONTEND_ORIGIN;

    expect(result.status).toBe(500);
    expect(result.headers["Access-Control-Allow-Origin"]).toBe("https://app.example.com");
    expect(result.body).toEqual({
      ok: false,
      error: "The scan service could not complete this request.",
    });
  });
});
