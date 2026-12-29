import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { isUnfinishedScanJobStatus } from "@/lib/scans/scan-job-lease";
import type {
  ProjectScanStatusResult,
  StartProjectScanResult,
} from "@/lib/scans/customer-scan-status";
import { loadCustomerScanStatus } from "@/services/customer-scan-status";
import { getProjectScanData } from "@/services/projects";
import {
  createInitialScanJob,
  listScanJobsForProject,
  ScanJobError,
} from "@/services/scan-jobs";

export type { ProjectScanStatusResult, StartProjectScanResult };

function customerScanStartError(error: unknown): string {
  if (error instanceof ScanJobError) {
    if (error.code === "project_not_found") {
      return "Project not found.";
    }
    if (error.code === "needs_investigation") {
      return "This scan needs a closer look before it can continue. Your existing leads are safe. Please try again later.";
    }
    if (error.code === "unfinished_job_exists") {
      return "A scan is already running for this project.";
    }
  }
  return "The scan could not be started. Please try again.";
}

function startResult(scanJobId: string): StartProjectScanResult {
  return { ok: true, scanJobId, syncLogId: scanJobId };
}

/**
 * Creates or reuses a durable initial scan job for an already authenticated
 * owner. Does not run Reddit scraping. The independent worker remains the
 * only scan executor.
 */
export async function startOwnedProjectScan(input: {
  userId: string;
  projectId: string;
  serviceClient: SupabaseClient;
}): Promise<StartProjectScanResult> {
  const project = await getProjectScanData(input.userId, input.projectId);
  if (!project) {
    return { ok: false, error: "Project not found." };
  }

  try {
    const jobs = await listScanJobsForProject(input.serviceClient, input.projectId);
    const ownedJobs = jobs.filter((job) => job.userId === input.userId);
    const unfinished = ownedJobs.find((job) => isUnfinishedScanJobStatus(job.status));
    if (unfinished) {
      return startResult(unfinished.id);
    }

    const succeededInitial = ownedJobs.find(
      (job) => job.scanKind === "initial" && job.status === "succeeded",
    );
    if (succeededInitial) {
      return startResult(succeededInitial.id);
    }

    const job = await createInitialScanJob(input.serviceClient, {
      userId: input.userId,
      projectId: input.projectId,
    });
    return startResult(job.id);
  } catch (error) {
    if (error instanceof ScanJobError && error.code === "unfinished_job_exists") {
      const jobs = await listScanJobsForProject(input.serviceClient, input.projectId);
      const existing = jobs.find(
        (job) => job.userId === input.userId && isUnfinishedScanJobStatus(job.status),
      );
      if (existing) {
        return startResult(existing.id);
      }
    }
    return { ok: false, error: customerScanStartError(error) };
  }
}

/**
 * Customer-visible scan status for an already authenticated owner.
 * Prefers durable `scan_jobs` and falls back to historical `sync_logs`.
 */
export async function getOwnedProjectScanStatus(input: {
  userId: string;
  projectId: string;
  userClient: SupabaseClient;
}): Promise<ProjectScanStatusResult> {
  const project = await getProjectScanData(input.userId, input.projectId);
  if (!project) {
    return { ok: false, error: "Project not found." };
  }

  try {
    const data = await loadCustomerScanStatus(input.userClient, input.userId, input.projectId);
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      error: "Scan status could not be loaded. Please try again.",
      retryable: true,
    };
  }
}
