import { describe, expect, it } from "vitest";

import {
  getCompletedScanRedirect,
  getProjectDashboardPath,
  getScanProgressLabel,
  inferScanStageFromJobStatus,
} from "@/lib/scans/scan-progress";

describe("completion redirect behavior", () => {
  it("redirects to the project dashboard only when the scan completed", () => {
    expect(getCompletedScanRedirect("project-1", "completed")).toBe(
      "/projects/project-1/dashboard",
    );
    expect(getProjectDashboardPath("project-1")).toBe("/projects/project-1/dashboard");
  });

  it("does not redirect while scanning, scoring, failed, or not started", () => {
    expect(getCompletedScanRedirect("project-1", "scanning")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "scoring")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "failed")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "not_started")).toBeNull();
  });
});

describe("inferScanStageFromJobStatus", () => {
  it("maps durable job statuses onto the existing first-scan popup stages", () => {
    expect(inferScanStageFromJobStatus(null)).toBe("not_started");
    expect(inferScanStageFromJobStatus("accepted")).toBe("scanning");
    expect(inferScanStageFromJobStatus("persisting")).toBe("scanning");
    expect(inferScanStageFromJobStatus("processing")).toBe("scoring");
    expect(inferScanStageFromJobStatus("succeeded")).toBe("completed");
    expect(inferScanStageFromJobStatus("failed")).toBe("failed");
    expect(inferScanStageFromJobStatus("needs_investigation")).toBe("failed");
  });
});

describe("getScanProgressLabel", () => {
  it("uses Scoring leads for Gemini qualification, not Phase 8", () => {
    expect(getScanProgressLabel("scoring")).toBe("Scoring leads");
    expect(getScanProgressLabel("scanning")).toBe("Finding your leads");
    expect(getScanProgressLabel("failed")).toBe("Scan failed");
  });
});
