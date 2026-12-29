import { describe, expect, it } from "vitest";

import {
  getCompletedScanRedirect,
  getProjectDashboardPath,
  getDashboardScanStatusCopy,
  getScanFailureMessage,
  getScanPopupWaitMessage,
  getScanPopupWaitState,
  getScanProgressLabel,
  inferScanStageFromJobStatus,
  isActiveCustomerScanStage,
  isTerminalCustomerScanStage,
  SCAN_NEEDS_INVESTIGATION_MESSAGE,
  SCAN_POPUP_STILL_RUNNING_MS,
  SCAN_STILL_RUNNING_MESSAGE,
  SCAN_WORKER_CLAIM_WAIT_MS,
  SCAN_WORKER_UNAVAILABLE_MESSAGE,
} from "@/lib/scans/scan-progress";
import {
  DAILY_SCAN_FAILURE_MESSAGE,
  INITIAL_SCAN_FAILURE_MESSAGE,
} from "@/lib/scans/scan-job-retry";

describe("completion redirect behavior", () => {
  it("redirects to the project dashboard only when the scan completed", () => {
    expect(getCompletedScanRedirect("project-1", "completed")).toBe(
      "/projects/project-1/dashboard",
    );
    expect(getProjectDashboardPath("project-1")).toBe("/projects/project-1/dashboard");
  });

  it("does not redirect while scanning, scoring, failed, investigation, or not started", () => {
    expect(getCompletedScanRedirect("project-1", "scanning")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "scoring")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "failed")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "needs_investigation")).toBeNull();
    expect(getCompletedScanRedirect("project-1", "not_started")).toBeNull();
  });
});

describe("inferScanStageFromJobStatus", () => {
  it("maps every durable job status onto a customer-visible stage", () => {
    expect(inferScanStageFromJobStatus(null)).toBe("not_started");
    expect(inferScanStageFromJobStatus("accepted")).toBe("scanning");
    expect(inferScanStageFromJobStatus("leased")).toBe("scanning");
    expect(inferScanStageFromJobStatus("actor_running")).toBe("scanning");
    expect(inferScanStageFromJobStatus("retrieving")).toBe("scanning");
    expect(inferScanStageFromJobStatus("persisting")).toBe("scanning");
    expect(inferScanStageFromJobStatus("processing")).toBe("scoring");
    expect(inferScanStageFromJobStatus("succeeded")).toBe("completed");
    expect(inferScanStageFromJobStatus("failed")).toBe("failed");
    expect(inferScanStageFromJobStatus("needs_investigation")).toBe("needs_investigation");
  });

  it("does not treat scrape completion as overall success", () => {
    expect(inferScanStageFromJobStatus("persisting")).not.toBe("completed");
    expect(inferScanStageFromJobStatus("processing")).not.toBe("completed");
  });
});

describe("getScanProgressLabel", () => {
  it("distinguishes queued work, Reddit scraping, and downstream scoring", () => {
    expect(getScanProgressLabel("scanning", "accepted")).toBe("Scan queued");
    expect(getScanProgressLabel("scanning", "actor_running")).toBe("Scanning Reddit");
    expect(getScanProgressLabel("scanning", "retrieving")).toBe("Scanning Reddit");
    expect(getScanProgressLabel("scoring", "processing")).toBe("Scoring leads");
    expect(getScanProgressLabel("completed")).toBe("Scan complete");
    expect(getScanProgressLabel("failed")).toBe("Scan failed");
    expect(getScanProgressLabel("needs_investigation")).toBe("Scan needs attention");
  });

  it("uses Scoring leads for Gemini qualification, not Phase 8", () => {
    expect(getScanProgressLabel("scoring")).toBe("Scoring leads");
    expect(getScanProgressLabel("scanning")).toBe("Finding your leads");
    expect(getScanProgressLabel("failed")).toBe("Scan failed");
  });
});

describe("customer scan stage helpers", () => {
  it("treats investigation as terminal for popup polling and distinct from ordinary failure", () => {
    expect(isTerminalCustomerScanStage("needs_investigation")).toBe(true);
    expect(isTerminalCustomerScanStage("failed")).toBe(true);
    expect(isActiveCustomerScanStage("scanning")).toBe(true);
    expect(isActiveCustomerScanStage("needs_investigation")).toBe(false);
  });
});

describe("popup timeout and worker-unavailable handling", () => {
  it("keeps an active scan in the loading state before the wait thresholds", () => {
    expect(
      getScanPopupWaitState({
        stage: "scanning",
        jobStatus: "accepted",
        elapsedMs: SCAN_WORKER_CLAIM_WAIT_MS - 1,
      }),
    ).toBe("active");
  });

  it("reports a queued scan as worker-unavailable without marking it failed", () => {
    expect(
      getScanPopupWaitState({
        stage: "scanning",
        jobStatus: "accepted",
        elapsedMs: SCAN_WORKER_CLAIM_WAIT_MS,
      }),
    ).toBe("worker_unavailable");
    expect(getScanPopupWaitMessage("worker_unavailable")).toBe(SCAN_WORKER_UNAVAILABLE_MESSAGE);
  });

  it("reports a long-running scan as still running in the background", () => {
    expect(
      getScanPopupWaitState({
        stage: "scoring",
        jobStatus: "processing",
        elapsedMs: SCAN_POPUP_STILL_RUNNING_MS,
      }),
    ).toBe("still_running");
    expect(getScanPopupWaitMessage("still_running")).toBe(SCAN_STILL_RUNNING_MESSAGE);
  });

  it("does not apply timeout messaging to completed, failed, or investigation states", () => {
    expect(
      getScanPopupWaitState({
        stage: "completed",
        jobStatus: "succeeded",
        elapsedMs: SCAN_POPUP_STILL_RUNNING_MS,
      }),
    ).toBe("active");
    expect(
      getScanPopupWaitState({
        stage: "failed",
        jobStatus: "failed",
        elapsedMs: SCAN_POPUP_STILL_RUNNING_MS,
      }),
    ).toBe("active");
    expect(
      getScanPopupWaitState({
        stage: "needs_investigation",
        jobStatus: "needs_investigation",
        elapsedMs: SCAN_POPUP_STILL_RUNNING_MS,
      }),
    ).toBe("active");
  });
});

describe("dashboard scan status copy", () => {
  it("describes queued, processing, completed, failed, and investigation states", () => {
    expect(
      getDashboardScanStatusCopy({ stage: "scanning", jobStatus: "accepted" }),
    ).toBe("Scan queued");
    expect(
      getDashboardScanStatusCopy({ stage: "scoring", jobStatus: "processing" }),
    ).toBe("Scoring leads");
    expect(getDashboardScanStatusCopy({ stage: "completed", jobStatus: "succeeded" })).toBe(
      "The latest scan finished successfully.",
    );
    expect(
      getDashboardScanStatusCopy({
        stage: "failed",
        jobStatus: "failed",
        errorMessage: "The Reddit scan failed. Please try again.",
      }),
    ).toBe("The Reddit scan failed. Please try again.");
    expect(
      getDashboardScanStatusCopy({
        stage: "needs_investigation",
        jobStatus: "needs_investigation",
        errorMessage: SCAN_NEEDS_INVESTIGATION_MESSAGE,
      }),
    ).toBe(SCAN_NEEDS_INVESTIGATION_MESSAGE);
  });
});

describe("customer-facing failure copy", () => {
  it("uses stored customer messages and approved fallbacks", () => {
    expect(getScanFailureMessage("initial", "The Reddit scan failed. Please try again.")).toBe(
      "The Reddit scan failed. Please try again.",
    );
    expect(getScanFailureMessage("initial", null)).toBe(INITIAL_SCAN_FAILURE_MESSAGE);
    expect(getScanFailureMessage("daily", null)).toBe(DAILY_SCAN_FAILURE_MESSAGE);
    expect(SCAN_NEEDS_INVESTIGATION_MESSAGE).toContain("closer look");
  });
});
