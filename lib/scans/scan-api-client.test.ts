import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession },
  }),
}));

import {
  getProjectScanStatusRequest,
  isScanApiConfigurationError,
  readScanApiBaseUrl,
  SCAN_API_NOT_CONFIGURED_MESSAGE,
  startProjectScanRequest,
} from "@/lib/scans/scan-api-client";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  getSession.mockResolvedValue({
    data: { session: { access_token: "user-access-token" } },
  });
});

describe("frontend scan API client", () => {
  it("reads a configurable HTTP API base URL and rejects invalid values", () => {
    expect(readScanApiBaseUrl("https://api.example.com/")).toBe("https://api.example.com");
    expect(readScanApiBaseUrl("")).toBeNull();
    expect(readScanApiBaseUrl("not-a-url")).toBeNull();
    expect(readScanApiBaseUrl("ftp://api.example.com")).toBeNull();
  });

  it("fails safely when the API base URL is missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "");

    await expect(startProjectScanRequest("project-1")).resolves.toEqual({
      ok: false,
      error: SCAN_API_NOT_CONFIGURED_MESSAGE,
    });
    expect(isScanApiConfigurationError(SCAN_API_NOT_CONFIGURED_MESSAGE)).toBe(true);
    expect(isScanApiConfigurationError("The scan failed. Please try again.")).toBe(false);
  });

  it("sends the authenticated Bearer token to the configured API", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.com");
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ ok: true, scanJobId: "job-1", syncLogId: "job-1" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(startProjectScanRequest("project-1")).resolves.toEqual({
      ok: true,
      scanJobId: "job-1",
      syncLogId: "job-1",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://api.example.com/api/projects/project-1/scan/run", {
      method: "POST",
      headers: {
        Authorization: "Bearer user-access-token",
        "Content-Type": "application/json",
      },
    });
  });

  it("loads scan status from the configured API", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.com");
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({
        ok: true,
        data: { stage: "scanning", jobStatus: "accepted" },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getProjectScanStatusRequest("project-1")).resolves.toEqual({
      ok: true,
      data: { stage: "scanning", jobStatus: "accepted" },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/api/projects/project-1/scan/status",
      expect.objectContaining({ method: "GET" }),
    );
  });
});
