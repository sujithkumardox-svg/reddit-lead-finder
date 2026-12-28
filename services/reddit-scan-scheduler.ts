import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  isDailyScanningActive,
  resolveDueDailySlot,
} from "@/lib/scans/scan-job-schedule";
import { initialScanHasDurableE2ESuccess } from "@/services/scan-job-e2e-verification";
import {
  createDailyScanJob,
  listScanJobsForProject,
  listSucceededInitialScanJobs,
  ScanJobError,
} from "@/services/scan-jobs";

export type RedditScanSchedulerDeps = {
  client: SupabaseClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

export type ScheduleDueDailyScansResult = {
  examinedProjects: number;
  createdJobs: number;
  skippedProjects: number;
};

function nowDate(deps: RedditScanSchedulerDeps): Date {
  return deps.now?.() ?? new Date();
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isProjectActive(
  client: SupabaseClient,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("projects")
    .select("id, user_id, is_active")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new Error("Failed to verify project ownership for daily scheduling.");
  }

  return Boolean(data && data.id === projectId && data.user_id === userId && data.is_active);
}

/**
 * Creates at most one due daily job per eligible project. Duplicate slots
 * are rejected by the existing unique daily-slot index.
 */
export async function scheduleDueDailyScans(
  deps: RedditScanSchedulerDeps,
): Promise<ScheduleDueDailyScansResult> {
  const now = nowDate(deps);
  const candidates = await listSucceededInitialScanJobs(deps.client);
  let createdJobs = 0;
  let skippedProjects = 0;

  for (const candidate of candidates) {
    try {
      const active = await isProjectActive(
        deps.client,
        candidate.projectId,
        candidate.userId,
      );
      if (!active) {
        skippedProjects += 1;
        continue;
      }

      const jobs = await listScanJobsForProject(deps.client, candidate.projectId);
      const ownedJobs = jobs.filter((job) => job.userId === candidate.userId);
      if (!isDailyScanningActive(ownedJobs)) {
        skippedProjects += 1;
        continue;
      }
      const initialJob = ownedJobs.find(
        (job) => job.scanKind === "initial" && job.status === "succeeded",
      );
      if (!initialJob || !(await initialScanHasDurableE2ESuccess(deps.client, initialJob, now))) {
        skippedProjects += 1;
        continue;
      }
      const slot = resolveDueDailySlot(ownedJobs, now);
      if (!slot) {
        skippedProjects += 1;
        continue;
      }

      await createDailyScanJob(deps.client, {
        userId: candidate.userId,
        projectId: candidate.projectId,
        scheduledFor: slot,
      });
      createdJobs += 1;
    } catch (error) {
      skippedProjects += 1;
      if (
        error instanceof ScanJobError &&
        (error.code === "daily_slot_exists" ||
          error.code === "unfinished_job_exists" ||
          error.code === "needs_investigation" ||
          error.code === "initial_scan_required" ||
          error.code === "project_not_found")
      ) {
        continue;
      }
      console.error("[reddit-scan-scheduler] Failed to schedule a daily scan.", {
        projectId: candidate.projectId,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  return {
    examinedProjects: candidates.length,
    createdJobs,
    skippedProjects,
  };
}

export async function runRedditScanSchedulerLoop(
  deps: RedditScanSchedulerDeps,
  options?: {
    pollIntervalMs?: number;
    shouldStop?: () => boolean;
  },
): Promise<void> {
  const pollIntervalMs = options?.pollIntervalMs ?? 30_000;
  const sleep = deps.sleep ?? defaultSleep;

  while (!options?.shouldStop?.()) {
    await scheduleDueDailyScans(deps);
    if (options?.shouldStop?.()) {
      break;
    }
    await sleep(pollIntervalMs);
  }
}
