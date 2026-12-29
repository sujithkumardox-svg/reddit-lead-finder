import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/scans/scan-api-proxy", () => ({
  proxyStartProjectScan: vi.fn(),
  proxyProjectScanStatus: vi.fn(),
}));

import { getProjectScanStatusAction, startProjectScanAction } from "@/actions/scans";
import { proxyProjectScanStatus, proxyStartProjectScan } from "@/lib/scans/scan-api-proxy";

const mockedStart = vi.mocked(proxyStartProjectScan);
const mockedStatus = vi.mocked(proxyProjectScanStatus);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("scan server action compatibility wrappers", () => {
  it("forwards start scan to the backend API proxy", async () => {
    mockedStart.mockResolvedValueOnce({ ok: true, scanJobId: "job-1", syncLogId: "job-1" });

    await expect(startProjectScanAction("project-1")).resolves.toEqual({
      ok: true,
      scanJobId: "job-1",
      syncLogId: "job-1",
    });
    expect(mockedStart).toHaveBeenCalledWith("project-1");
  });

  it("forwards status reads to the backend API proxy", async () => {
    mockedStatus.mockResolvedValueOnce({
      ok: true,
      data: {
        stage: "scanning",
        jobStatus: "accepted",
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

    await expect(getProjectScanStatusAction("project-1")).resolves.toEqual({
      ok: true,
      data: expect.objectContaining({ stage: "scanning" }),
    });
    expect(mockedStatus).toHaveBeenCalledWith("project-1");
  });
});
