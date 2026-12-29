import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/scans/scan-api-proxy", () => ({
  proxyStartProjectScan: vi.fn(),
}));

import { POST } from "@/app/api/projects/[id]/scan/run/route";
import { proxyStartProjectScan } from "@/lib/scans/scan-api-proxy";

const mockedStart = vi.mocked(proxyStartProjectScan);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/projects/[id]/scan/run", () => {
  it("forwards the request to the standalone backend API", async () => {
    mockedStart.mockResolvedValueOnce({
      ok: true,
      scanJobId: "job-1",
      syncLogId: "job-1",
    });

    const response = await POST(new Request("http://localhost/api/projects/project-1/scan/run"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(mockedStart).toHaveBeenCalledWith("project-1");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      scanJobId: "job-1",
      syncLogId: "job-1",
    });
  });

  it("returns 401 when the caller is not signed in", async () => {
    mockedStart.mockResolvedValueOnce({
      ok: false,
      error: "You must be signed in to start a scan.",
    });

    const response = await POST(new Request("http://localhost/api/projects/project-1/scan/run"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(response.status).toBe(401);
  });

  it("returns 404 when the project is not owned by the caller", async () => {
    mockedStart.mockResolvedValueOnce({
      ok: false,
      error: "Project not found.",
    });

    const response = await POST(new Request("http://localhost/api/projects/project-1/scan/run"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(response.status).toBe(404);
  });
});
