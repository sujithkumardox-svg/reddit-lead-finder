import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/scans/scan-api-proxy", () => ({
  proxyProjectScanStatus: vi.fn(),
}));

import { GET } from "@/app/api/projects/[id]/scan/status/route";
import { proxyProjectScanStatus } from "@/lib/scans/scan-api-proxy";

const mockedStatus = vi.mocked(proxyProjectScanStatus);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/projects/[id]/scan/status", () => {
  it("returns the durable customer scan status contract", async () => {
    mockedStatus.mockResolvedValueOnce({
      ok: true,
      data: {
        stage: "scoring",
        jobStatus: "processing",
        scanKind: "initial",
        scanJobId: "job-1",
        syncLogId: "job-1",
        source: "scan_job",
        leadsFound: 0,
        errorMessage: null,
        dashboardPath: null,
        initiatedAt: "2026-12-24T10:20:00.000Z",
      },
    });

    const response = await GET(new Request("http://localhost/api/projects/project-1/scan/status"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(mockedStatus).toHaveBeenCalledWith("project-1");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      data: expect.objectContaining({
        stage: "scoring",
        jobStatus: "processing",
        scanJobId: "job-1",
      }),
    });
  });

  it("returns 401 when the caller is not signed in", async () => {
    mockedStatus.mockResolvedValueOnce({
      ok: false,
      error: "You must be signed in to view scan status.",
    });

    const response = await GET(new Request("http://localhost/api/projects/project-1/scan/status"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(response.status).toBe(401);
  });

  it("returns 404 when the project is not owned by the caller", async () => {
    mockedStatus.mockResolvedValueOnce({
      ok: false,
      error: "Project not found.",
    });

    const response = await GET(new Request("http://localhost/api/projects/project-1/scan/status"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(response.status).toBe(404);
  });
});
