"use server";

import { getCompletedScanRedirect, inferScanStageFromJobStatus } from "@/lib/scans/scan-progress";
import { createClient } from "@/lib/supabase/server";
import { resolvePollingUserId, resolveScanAccessToken } from "@/lib/supabase/scan-session";
import { createWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import { countProjectQueueRowsSince } from "@/services/gemini-qualification-queue";
import { countLeadsCreatedSince } from "@/services/reddit-leads";
import { getProjectScanData } from "@/services/projects";
import {
  createInitialScanJob,
  getLatestCustomerScanJob,
  listScanJobsForProject,
  ScanJobError,
} from "@/services/scan-jobs";
import {
  getLatestScan,
  inferScanStage,
} from "@/services/sync-logs";
import { isUnfinishedScanJobStatus } from "@/lib/scans/scan-job-lease";
import type { ScanProgressStage } from "@/types/sync-logs";

export type StartProjectScanResult =
  | { ok: true; syncLogId: string }
  | { ok: false; error: string };

export type ProjectScanStatus = {
  stage: ScanProgressStage;
  syncLogId: string | null;
  leadsFound: number;
  errorMessage: string | null;
  dashboardPath: string | null;
};

export type ProjectScanStatusResult =
  | { ok: true; data: ProjectScanStatus }
  | { ok: false; error: string; retryable?: boolean };

function customerScanStartError(error: unknown): string {
  if (error instanceof ScanJobError) {
    if (error.code === "project_not_found") {
      return "Project not found.";
    }
    if (error.code === "unfinished_job_exists" || error.code === "needs_investigation") {
      return "A scan is already running for this project.";
    }
  }
  return "The scan could not be started. Please try again.";
}

/**
 * Authenticated first-scan start. Creates a durable initial `scan_jobs`
 * row and returns immediately. The independent scan worker claims and
 * executes the job. This action never runs the Reddit scanning pipeline.
 */
export async function startProjectScanAction(projectId: string): Promise<StartProjectScanResult> {
  const supabase = await createClient();
  const access = await resolveScanAccessToken(supabase.auth);

  if (!access.ok) {
    return { ok: false, error: access.error };
  }

  const project = await getProjectScanData(access.userId, projectId);
  if (!project) {
    return { ok: false, error: "Project not found." };
  }

  try {
    const workerClient = createWorkerSupabaseClient();
    const jobs = await listScanJobsForProject(workerClient, projectId);
    const ownedJobs = jobs.filter((job) => job.userId === access.userId);
    const unfinished = ownedJobs.find((job) => isUnfinishedScanJobStatus(job.status));
    if (unfinished) {
      return { ok: true, syncLogId: unfinished.id };
    }

    const succeededInitial = ownedJobs.find(
      (job) => job.scanKind === "initial" && job.status === "succeeded",
    );
    if (succeededInitial) {
      return { ok: true, syncLogId: succeededInitial.id };
    }

    const job = await createInitialScanJob(workerClient, {
      userId: access.userId,
      projectId,
    });
    return { ok: true, syncLogId: job.id };
  } catch (error) {
    if (error instanceof ScanJobError && error.code === "unfinished_job_exists") {
      const workerClient = createWorkerSupabaseClient();
      const jobs = await listScanJobsForProject(workerClient, projectId);
      const existing = jobs.find(
        (job) => job.userId === access.userId && isUnfinishedScanJobStatus(job.status),
      );
      if (existing) {
        return { ok: true, syncLogId: existing.id };
      }
    }
    return { ok: false, error: customerScanStartError(error) };
  }
}

/**
 * Authenticated scan progress for the "Finding Your Leads" popup.
 * Prefers the durable `scan_jobs` lifecycle and falls back to historical
 * `sync_logs` rows when no scan job exists yet.
 */
export async function getProjectScanStatusAction(
  projectId: string,
): Promise<ProjectScanStatusResult> {
  const supabase = await createClient();
  const access = await resolvePollingUserId(supabase.auth);

  if (!access.ok) {
    return { ok: false, error: access.error, retryable: access.retryable };
  }

  const project = await getProjectScanData(access.userId, projectId);
  if (!project) {
    return { ok: false, error: "Project not found." };
  }

  const latestJob = await getLatestCustomerScanJob(supabase, access.userId, projectId);
  if (latestJob) {
    const stage = inferScanStageFromJobStatus(latestJob.status);
    const leadsFound =
      stage === "completed"
        ? await countLeadsCreatedSince(access.userId, projectId, latestJob.initiatedAt)
        : 0;

    return {
      ok: true,
      data: {
        stage,
        syncLogId: latestJob.syncLogId ?? latestJob.id,
        leadsFound,
        errorMessage:
          stage === "failed"
            ? (latestJob.customerMessage ?? "The scan failed. Please try again.")
            : null,
        dashboardPath: getCompletedScanRedirect(projectId, stage),
      },
    };
  }

  const latest = await getLatestScan(access.userId, projectId);
  let hasQueueRowsSinceStart = false;

  if (latest?.status === "running") {
    hasQueueRowsSinceStart = (await countProjectQueueRowsSince(projectId, latest.startedAt)) > 0;
  }

  const stage = inferScanStage({ latest, hasQueueRowsSinceStart });

  return {
    ok: true,
    data: {
      stage,
      syncLogId: latest?.id ?? null,
      leadsFound: latest?.leadsFound ?? 0,
      errorMessage: latest?.errorMessage ?? null,
      dashboardPath: getCompletedScanRedirect(projectId, stage),
    },
  };
}
