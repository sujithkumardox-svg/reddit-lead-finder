import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  DEFAULT_SCAN_JOB_LEASE_MS,
  dailyScanJobConfig,
  initialScanJobConfig,
  resolveRedditSearchSort,
  resolveScanMaxChargeUsd,
} from "@/lib/scans/scan-job-config";
import {
  isUnfinishedScanJobStatus,
  requiresInvestigationForUnsavedActorStart,
} from "@/lib/scans/scan-job-lease";
import {
  buildScanJobSearchSnapshot,
  validateScanJobSearchSnapshot,
} from "@/lib/scans/scan-job-snapshot";
import type {
  ClaimScanJobInput,
  CreateDailyScanJobInput,
  CreateScanJobInput,
  ScanJobAttemptHistoryEntry,
  ScanJobKind,
  ScanJobRow,
  ScanJobSearchSort,
  ScanJobSearchTime,
  ScanJobStatus,
} from "@/types/scan-jobs";
import {
  SCAN_JOB_CLAIMABLE_STATUSES,
  SCAN_JOB_TERMINAL_STATUSES,
} from "@/types/scan-jobs";
import { initialScanHasDurableE2ESuccess } from "@/services/scan-job-e2e-verification";

/**
 * Data access layer for `public.scan_jobs`. This is the only module
 * allowed to query or mutate that table. Job creation verifies project
 * ownership explicitly; foreign keys alone are not treated as
 * authorization. Worker updates require the current lease token.
 *
 * Claim, heartbeat, Actor-start recording, and lease updates go through
 * database functions so predicates use Postgres `now()` and Actor-start
 * recording can increment `attempt_count` in one statement.
 *
 * This module does not start Apify runs, retrieve datasets, or connect
 * to the customer-facing scan button.
 */

export const SCAN_JOB_COLUMNS =
  "id, project_id, user_id, sync_log_id, scan_kind, status, search_time, search_sort, keyword_terms, intent_terms, pain_terms, search_terms, max_charge_usd, scheduled_for, initiated_at, accepted_at, actor_start_requested_at, actor_started_at, completed_at, attempt_count, max_attempts, next_attempt_at, attempt_history, apify_run_id, apify_dataset_id, actor_status, dataset_offset, dataset_items_seen, posts_persisted, held_post_count, lease_owner, lease_token, lease_expires_at, heartbeat_at, last_error, customer_message, created_at, updated_at";

/** Columns granted to authenticated customers. Worker-control fields stay service-role only. */
export const CUSTOMER_SCAN_JOB_COLUMNS =
  "id, project_id, user_id, sync_log_id, scan_kind, status, scheduled_for, initiated_at, accepted_at, completed_at, customer_message, created_at, updated_at";

export type CustomerScanJobRow = Pick<
  ScanJobRow,
  | "id"
  | "projectId"
  | "userId"
  | "syncLogId"
  | "scanKind"
  | "status"
  | "scheduledFor"
  | "initiatedAt"
  | "acceptedAt"
  | "completedAt"
  | "customerMessage"
  | "createdAt"
  | "updatedAt"
>;

const SCAN_JOB_KINDS: readonly ScanJobKind[] = ["initial", "daily"];
const SCAN_JOB_STATUSES: readonly ScanJobStatus[] = [
  "accepted",
  "leased",
  "actor_running",
  "retrieving",
  "persisting",
  "processing",
  "succeeded",
  "failed",
  "needs_investigation",
];
const SEARCH_TIMES: readonly ScanJobSearchTime[] = ["week", "day"];
const SEARCH_SORTS: readonly ScanJobSearchSort[] = ["relevance", "new"];

const UNFINISHED_JOB_CONSTRAINT = "scan_jobs_one_unfinished_per_project";
const DAILY_SLOT_CONSTRAINT = "scan_jobs_daily_slot_unique";

export class ScanJobError extends Error {
  readonly code:
    | "project_not_found"
    | "sync_log_mismatch"
    | "unfinished_job_exists"
    | "daily_slot_exists"
    | "needs_investigation"
    | "initial_scan_required"
    | "claim_rejected"
    | "lease_lost"
    | "attempt_limit_reached"
    | "investigation_required"
    | "database";

  constructor(message: string, code: ScanJobError["code"]) {
    super(message);
    this.name = "ScanJobError";
    this.code = code;
  }
}

type ScanJobRecord = Record<string, unknown>;

type OwnedProjectSearchRow = {
  id: string;
  user_id: string;
  keywords: unknown;
  intent_phrases: unknown;
  pain_phrases: unknown;
};

function asKind(value: unknown): ScanJobKind {
  return SCAN_JOB_KINDS.includes(value as ScanJobKind) ? (value as ScanJobKind) : "initial";
}

function asStatus(value: unknown): ScanJobStatus {
  return SCAN_JOB_STATUSES.includes(value as ScanJobStatus)
    ? (value as ScanJobStatus)
    : "needs_investigation";
}

function asSearchTime(value: unknown): ScanJobSearchTime {
  return SEARCH_TIMES.includes(value as ScanJobSearchTime)
    ? (value as ScanJobSearchTime)
    : "week";
}

function asSearchSort(value: unknown): ScanJobSearchSort {
  return SEARCH_SORTS.includes(value as ScanJobSearchSort)
    ? (value as ScanJobSearchSort)
    : "relevance";
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function asAttemptHistory(value: unknown): ScanJobAttemptHistoryEntry[] {
  return Array.isArray(value) ? (value as ScanJobAttemptHistoryEntry[]) : [];
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

function mapRowToScanJob(row: ScanJobRecord): ScanJobRow {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    userId: row.user_id as string,
    syncLogId: (row.sync_log_id as string | null) ?? null,
    scanKind: asKind(row.scan_kind),
    status: asStatus(row.status),
    searchTime: asSearchTime(row.search_time),
    searchSort: asSearchSort(row.search_sort),
    keywordTerms: asStringArray(row.keyword_terms),
    intentTerms: asStringArray(row.intent_terms),
    painTerms: asStringArray(row.pain_terms),
    searchTerms: asStringArray(row.search_terms),
    maxChargeUsd: asNumber(row.max_charge_usd),
    scheduledFor: (row.scheduled_for as string | null) ?? null,
    initiatedAt: row.initiated_at as string,
    acceptedAt: row.accepted_at as string,
    actorStartRequestedAt: (row.actor_start_requested_at as string | null) ?? null,
    actorStartedAt: (row.actor_started_at as string | null) ?? null,
    completedAt: (row.completed_at as string | null) ?? null,
    attemptCount: asNumber(row.attempt_count),
    maxAttempts: asNumber(row.max_attempts),
    nextAttemptAt: row.next_attempt_at as string,
    attemptHistory: asAttemptHistory(row.attempt_history),
    apifyRunId: (row.apify_run_id as string | null) ?? null,
    apifyDatasetId: (row.apify_dataset_id as string | null) ?? null,
    actorStatus: (row.actor_status as string | null) ?? null,
    datasetOffset: asNumber(row.dataset_offset),
    datasetItemsSeen: asNumber(row.dataset_items_seen),
    postsPersisted: asNumber(row.posts_persisted),
    heldPostCount: asNumber(row.held_post_count),
    leaseOwner: (row.lease_owner as string | null) ?? null,
    leaseToken: (row.lease_token as string | null) ?? null,
    leaseExpiresAt: (row.lease_expires_at as string | null) ?? null,
    heartbeatAt: (row.heartbeat_at as string | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
    customerMessage: (row.customer_message as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function throwDatabaseError(scope: string, error: { message: string; code?: string }, fallback: string): never {
  console.error(scope, {
    message: error.message,
    code: error.code,
  });
  throw new ScanJobError(fallback, "database");
}

function firstRpcRow(data: unknown): ScanJobRecord | null {
  if (Array.isArray(data)) {
    return (data[0] as ScanJobRecord | undefined) ?? null;
  }
  if (data && typeof data === "object") {
    return data as ScanJobRecord;
  }
  return null;
}

function leaseSeconds(leaseDurationMs: number | undefined): number {
  return Math.max(1, Math.round((leaseDurationMs ?? DEFAULT_SCAN_JOB_LEASE_MS) / 1000));
}

function uniqueConflictText(error: { message?: string; details?: string; hint?: string }): string {
  return `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`;
}

async function loadOwnedProjectSearchRow(
  client: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<OwnedProjectSearchRow> {
  const { data, error } = await client
    .from("projects")
    .select("id, user_id, keywords, intent_phrases, pain_phrases")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throwDatabaseError(
      "loadOwnedProjectSearchRow Supabase error:",
      error,
      "Failed to verify project ownership.",
    );
  }

  if (!data || data.user_id !== userId || data.id !== projectId) {
    throw new ScanJobError("Project not found.", "project_not_found");
  }

  return data as OwnedProjectSearchRow;
}

async function assertOwnedSyncLog(
  client: SupabaseClient,
  userId: string,
  projectId: string,
  syncLogId: string,
): Promise<void> {
  const { data, error } = await client
    .from("sync_logs")
    .select("id, project_id, user_id")
    .eq("id", syncLogId)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throwDatabaseError(
      "assertOwnedSyncLog Supabase error:",
      error,
      "Failed to verify scan history ownership.",
    );
  }

  if (!data) {
    throw new ScanJobError(
      "The supplied scan history row does not belong to this project and user.",
      "sync_log_mismatch",
    );
  }
}

/**
 * Lists jobs a worker may try to claim. The later `claim_scan_job` RPC is
 * still the atomic claim; this query only finds candidates.
 */
export async function listClaimableScanJobIds(
  client: SupabaseClient,
  input?: {
    now?: Date;
    limit?: number;
  },
): Promise<string[]> {
  const nowIso = (input?.now ?? new Date()).toISOString();
  const limit = Math.max(1, input?.limit ?? 10);

  const { data, error } = await client
    .from("scan_jobs")
    .select("id")
    .in("status", [...SCAN_JOB_CLAIMABLE_STATUSES])
    .lte("next_attempt_at", nowIso)
    .or(`lease_token.is.null,lease_expires_at.lt.${nowIso}`)
    .order("initiated_at", { ascending: true })
    .limit(limit);

  if (error) {
    throwDatabaseError(
      "listClaimableScanJobIds Supabase error:",
      error,
      "Failed to list claimable scan jobs.",
    );
  }

  return (data ?? [])
    .map((row) => (row as { id?: unknown }).id)
    .filter((id): id is string => typeof id === "string" && id !== "");
}

/**
 * Lists scan jobs whose scrape finished and whose downstream work may
 * still be unfinished. Recovery uses this after drain so a processing
 * job can be completed without starting another Apify run.
 */
export async function listProcessingScanJobs(
  client: SupabaseClient,
  input?: {
    limit?: number;
  },
): Promise<ScanJobRow[]> {
  const limit = Math.max(1, input?.limit ?? 50);

  const { data, error } = await client
    .from("scan_jobs")
    .select(SCAN_JOB_COLUMNS)
    .eq("status", "processing")
    .order("initiated_at", { ascending: true })
    .limit(limit);

  if (error) {
    throwDatabaseError(
      "listProcessingScanJobs Supabase error:",
      error,
      "Failed to list processing scan jobs.",
    );
  }

  return ((data ?? []) as ScanJobRecord[]).map(mapRowToScanJob);
}

export async function listSucceededInitialScanJobs(
  client: SupabaseClient,
): Promise<Array<Pick<ScanJobRow, "projectId" | "userId">>> {
  const { data, error } = await client
    .from("scan_jobs")
    .select("project_id, user_id")
    .eq("scan_kind", "initial")
    .eq("status", "succeeded");

  if (error) {
    throwDatabaseError(
      "listSucceededInitialScanJobs Supabase error:",
      error,
      "Failed to list projects with a succeeded initial scan.",
    );
  }

  const seen = new Set<string>();
  const projects: Array<Pick<ScanJobRow, "projectId" | "userId">> = [];
  for (const row of data ?? []) {
    const projectId = (row as { project_id?: unknown }).project_id;
    const userId = (row as { user_id?: unknown }).user_id;
    if (typeof projectId !== "string" || typeof userId !== "string") {
      continue;
    }
    if (seen.has(projectId)) {
      continue;
    }
    seen.add(projectId);
    projects.push({ projectId, userId });
  }
  return projects;
}

function mapRowToCustomerScanJob(row: ScanJobRecord): CustomerScanJobRow {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    userId: row.user_id as string,
    syncLogId: (row.sync_log_id as string | null) ?? null,
    scanKind: asKind(row.scan_kind),
    status: asStatus(row.status),
    scheduledFor: (row.scheduled_for as string | null) ?? null,
    initiatedAt: row.initiated_at as string,
    acceptedAt: row.accepted_at as string,
    completedAt: (row.completed_at as string | null) ?? null,
    customerMessage: (row.customer_message as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export async function getLatestCustomerScanJob(
  client: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<CustomerScanJobRow | null> {
  const { data, error } = await client
    .from("scan_jobs")
    .select(CUSTOMER_SCAN_JOB_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .order("initiated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throwDatabaseError(
      "getLatestCustomerScanJob Supabase error:",
      error,
      "Failed to load scan status.",
    );
  }

  return data ? mapRowToCustomerScanJob(data as ScanJobRecord) : null;
}

export async function listScanJobsForProject(
  client: SupabaseClient,
  projectId: string,
): Promise<ScanJobRow[]> {
  const { data, error } = await client
    .from("scan_jobs")
    .select(SCAN_JOB_COLUMNS)
    .eq("project_id", projectId)
    .order("initiated_at", { ascending: false });

  if (error) {
    throwDatabaseError(
      "listScanJobsForProject Supabase error:",
      error,
      "Failed to load scan jobs for this project.",
    );
  }

  return ((data ?? []) as ScanJobRecord[]).map(mapRowToScanJob);
}

export async function getUnfinishedScanJob(
  client: SupabaseClient,
  projectId: string,
): Promise<ScanJobRow | null> {
  const { data, error } = await client
    .from("scan_jobs")
    .select(SCAN_JOB_COLUMNS)
    .eq("project_id", projectId)
    .not("status", "in", `(${SCAN_JOB_TERMINAL_STATUSES.join(",")})`)
    .maybeSingle();

  if (error) {
    throwDatabaseError(
      "getUnfinishedScanJob Supabase error:",
      error,
      "Failed to check for an unfinished scan job.",
    );
  }

  return data ? mapRowToScanJob(data as ScanJobRecord) : null;
}

async function assertSucceededInitialScan(
  client: SupabaseClient,
  projectId: string,
  userId: string,
): Promise<void> {
  const jobs = await listScanJobsForProject(client, projectId);
  const initial = jobs.find(
    (job) =>
      job.userId === userId && job.scanKind === "initial" && job.status === "succeeded",
  );
  if (!initial) {
    throw new ScanJobError(
      "Daily scans require a succeeded initial scan.",
      "initial_scan_required",
    );
  }

  const e2eComplete = await initialScanHasDurableE2ESuccess(client, initial);
  if (!e2eComplete) {
    throw new ScanJobError(
      "Daily scans require a succeeded initial scan.",
      "initial_scan_required",
    );
  }
}

async function assertNoUnfinishedScanJob(
  client: SupabaseClient,
  projectId: string,
): Promise<void> {
  const existing = await getUnfinishedScanJob(client, projectId);
  if (!existing) {
    return;
  }

  if (existing.status === "needs_investigation") {
    throw new ScanJobError(
      "This project has a scan that needs investigation.",
      "needs_investigation",
    );
  }

  throw new ScanJobError(
    "A scan is already in progress for this project.",
    "unfinished_job_exists",
  );
}

async function dailySlotExists(
  client: SupabaseClient,
  projectId: string,
  scheduledFor: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("scan_jobs")
    .select("id")
    .eq("project_id", projectId)
    .eq("scan_kind", "daily")
    .eq("scheduled_for", scheduledFor)
    .maybeSingle();

  if (error) {
    throwDatabaseError(
      "dailySlotExists Supabase error:",
      error,
      "Failed to check the daily scan slot.",
    );
  }

  return data != null;
}

async function classifyInsertConflict(
  client: SupabaseClient,
  input: CreateScanJobInput,
  kindConfig: ReturnType<typeof initialScanJobConfig> | ReturnType<typeof dailyScanJobConfig>,
  error: { message?: string; details?: string; hint?: string },
): Promise<never> {
  const conflictText = uniqueConflictText(error);

  if (conflictText.includes(DAILY_SLOT_CONSTRAINT)) {
    throw new ScanJobError(
      "A daily scan already exists for this project and scheduled slot.",
      "daily_slot_exists",
    );
  }

  if (conflictText.includes(UNFINISHED_JOB_CONSTRAINT)) {
    await assertNoUnfinishedScanJob(client, input.projectId);
    throw new ScanJobError(
      "A scan is already in progress for this project.",
      "unfinished_job_exists",
    );
  }

  const unfinished = await getUnfinishedScanJob(client, input.projectId);
  if (unfinished?.status === "needs_investigation") {
    throw new ScanJobError(
      "This project has a scan that needs investigation.",
      "needs_investigation",
    );
  }
  if (unfinished) {
    throw new ScanJobError(
      "A scan is already in progress for this project.",
      "unfinished_job_exists",
    );
  }

  if (
    kindConfig.scanKind === "daily" &&
    kindConfig.scheduledFor &&
    (await dailySlotExists(client, input.projectId, kindConfig.scheduledFor))
  ) {
    throw new ScanJobError(
      "A daily scan already exists for this project and scheduled slot.",
      "daily_slot_exists",
    );
  }

  throw new ScanJobError("Failed to create scan job.", "database");
}

function resolveAcceptedSnapshot(
  project: OwnedProjectSearchRow,
  provided?: CreateScanJobInput["snapshot"],
) {
  const fromProject = buildScanJobSearchSnapshot({
    keywords: project.keywords,
    intentPhrases: project.intent_phrases,
    painPhrases: project.pain_phrases,
  });

  if (!provided) {
    return fromProject;
  }

  const validated = validateScanJobSearchSnapshot(provided);
  if (
    validated.keywordTerms.join("\u0000") !== fromProject.keywordTerms.join("\u0000") ||
    validated.intentTerms.join("\u0000") !== fromProject.intentTerms.join("\u0000") ||
    validated.painTerms.join("\u0000") !== fromProject.painTerms.join("\u0000")
  ) {
    throw new ScanJobError(
      "The accepted search snapshot must match the project's stored terms.",
      "database",
    );
  }

  return validated;
}

async function insertAcceptedScanJob(
  client: SupabaseClient,
  input: CreateScanJobInput,
  kindConfig: ReturnType<typeof initialScanJobConfig> | ReturnType<typeof dailyScanJobConfig>,
  initiatedAt: string,
): Promise<ScanJobRow> {
  const project = await loadOwnedProjectSearchRow(client, input.userId, input.projectId);
  if (input.syncLogId) {
    await assertOwnedSyncLog(client, input.userId, input.projectId, input.syncLogId);
  }
  await assertNoUnfinishedScanJob(client, input.projectId);

  const snapshot = resolveAcceptedSnapshot(project, input.snapshot);
  const searchSort = input.searchSort ?? resolveRedditSearchSort();
  const maxChargeUsd = resolveScanMaxChargeUsd(kindConfig.scanKind, input.maxChargeUsd);
  const nowIso = new Date().toISOString();

  const { data, error } = await client
    .from("scan_jobs")
    .insert({
      project_id: input.projectId,
      user_id: input.userId,
      sync_log_id: input.syncLogId ?? null,
      scan_kind: kindConfig.scanKind,
      status: "accepted",
      search_time: kindConfig.searchTime,
      search_sort: searchSort,
      keyword_terms: snapshot.keywordTerms,
      intent_terms: snapshot.intentTerms,
      pain_terms: snapshot.painTerms,
      search_terms: snapshot.searchTerms,
      max_charge_usd: maxChargeUsd,
      scheduled_for: kindConfig.scheduledFor,
      initiated_at: initiatedAt,
      accepted_at: nowIso,
      attempt_count: 0,
      max_attempts: kindConfig.maxAttempts,
      next_attempt_at: nowIso,
      attempt_history: [],
      dataset_offset: 0,
      dataset_items_seen: 0,
      posts_persisted: 0,
      held_post_count: 0,
    })
    .select(SCAN_JOB_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505") {
      await classifyInsertConflict(client, input, kindConfig, error);
    }
    throwDatabaseError(
      "insertAcceptedScanJob Supabase error:",
      error,
      "Failed to create scan job.",
    );
  }

  return mapRowToScanJob(data as ScanJobRecord);
}

/**
 * Creates an accepted initial scan job after verifying project ownership
 * and the 13/6/6/25 snapshot. Does not start an Actor run.
 */
export async function createInitialScanJob(
  client: SupabaseClient,
  input: CreateScanJobInput,
): Promise<ScanJobRow> {
  const initiatedAt = new Date().toISOString();
  return insertAcceptedScanJob(client, input, initialScanJobConfig(), initiatedAt);
}

/**
 * Creates an accepted daily scan job for one UTC slot. Does not start an
 * Actor run.
 */
export async function createDailyScanJob(
  client: SupabaseClient,
  input: CreateDailyScanJobInput,
): Promise<ScanJobRow> {
  await assertSucceededInitialScan(client, input.projectId, input.userId);
  const kindConfig = dailyScanJobConfig(input.scheduledFor);
  return insertAcceptedScanJob(client, input, kindConfig, kindConfig.scheduledFor as string);
}

/**
 * Atomically claims one eligible job and writes a new lease token.
 * A saved Apify Run ID keeps the current lifecycle status so recovery
 * resumes that run. An unsaved start request is moved to
 * `needs_investigation` and never starts another paid run.
 */
export async function claimScanJob(
  client: SupabaseClient,
  input: ClaimScanJobInput,
): Promise<ScanJobRow> {
  const { data, error } = await client.rpc("claim_scan_job", {
    p_job_id: input.jobId,
    p_lease_owner: input.leaseOwner,
    p_lease_seconds: leaseSeconds(input.leaseDurationMs),
  });

  if (error) {
    throwDatabaseError(
      "claimScanJob Supabase error:",
      error,
      "Failed to claim scan job.",
    );
  }

  const row = firstRpcRow(data);
  if (!row) {
    throw new ScanJobError("The scan job could not be claimed.", "claim_rejected");
  }

  const claimed = mapRowToScanJob(row);
  if (
    claimed.status === "needs_investigation" ||
    requiresInvestigationForUnsavedActorStart(claimed)
  ) {
    throw new ScanJobError(
      "An Actor start was requested but no Run ID was saved. The job needs investigation.",
      "investigation_required",
    );
  }

  return claimed;
}

export async function heartbeatScanJob(
  client: SupabaseClient,
  input: {
    jobId: string;
    leaseToken: string;
    leaseDurationMs?: number;
  },
): Promise<ScanJobRow> {
  const { data, error } = await client.rpc("heartbeat_scan_job", {
    p_job_id: input.jobId,
    p_lease_token: input.leaseToken,
    p_lease_seconds: leaseSeconds(input.leaseDurationMs),
  });

  if (error) {
    throwDatabaseError(
      "heartbeatScanJob Supabase error:",
      error,
      "Failed to heartbeat scan job.",
    );
  }

  const row = firstRpcRow(data);
  if (!row) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }

  return mapRowToScanJob(row);
}

export type ScanJobLeaseUpdate = {
  status?: ScanJobStatus;
  completedAt?: string | null;
  nextAttemptAt?: string;
  attemptHistory?: ScanJobAttemptHistoryEntry[];
  /** First durable save only. Ordinary updates cannot clear or overwrite an existing Run ID. */
  apifyRunId?: string;
  apifyDatasetId?: string | null;
  actorStatus?: string | null;
  datasetOffset?: number;
  datasetItemsSeen?: number;
  postsPersisted?: number;
  heldPostCount?: number;
  lastError?: string | null;
  customerMessage?: string | null;
};

function toLeaseUpdatePatch(update: ScanJobLeaseUpdate): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (update.status !== undefined) patch.status = update.status;
  if (update.completedAt !== undefined) patch.completed_at = update.completedAt;
  if (update.nextAttemptAt !== undefined) patch.next_attempt_at = update.nextAttemptAt;
  if (update.attemptHistory !== undefined) patch.attempt_history = update.attemptHistory;
  if (update.apifyRunId !== undefined) patch.apify_run_id = update.apifyRunId;
  if (update.apifyDatasetId !== undefined) patch.apify_dataset_id = update.apifyDatasetId;
  if (update.actorStatus !== undefined) patch.actor_status = update.actorStatus;
  if (update.datasetOffset !== undefined) patch.dataset_offset = update.datasetOffset;
  if (update.datasetItemsSeen !== undefined) patch.dataset_items_seen = update.datasetItemsSeen;
  if (update.postsPersisted !== undefined) patch.posts_persisted = update.postsPersisted;
  if (update.heldPostCount !== undefined) patch.held_post_count = update.heldPostCount;
  if (update.lastError !== undefined) patch.last_error = update.lastError;
  if (update.customerMessage !== undefined) patch.customer_message = update.customerMessage;
  return patch;
}

/**
 * Applies a worker update only when the current lease token still matches
 * and the lease has not expired, using database time.
 */
export async function updateScanJobWithLease(
  client: SupabaseClient,
  input: {
    jobId: string;
    leaseToken: string;
    update: ScanJobLeaseUpdate;
  },
): Promise<ScanJobRow> {
  const { data, error } = await client.rpc("update_scan_job_with_lease", {
    p_job_id: input.jobId,
    p_lease_token: input.leaseToken,
    p_patch: toLeaseUpdatePatch(input.update),
  });

  if (error) {
    throwDatabaseError(
      "updateScanJobWithLease Supabase error:",
      error,
      "Failed to update scan job.",
    );
  }

  const row = firstRpcRow(data);
  if (!row) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }

  return mapRowToScanJob(row);
}

export async function getScanJobById(
  client: SupabaseClient,
  jobId: string,
): Promise<ScanJobRow | null> {
  const { data, error } = await client
    .from("scan_jobs")
    .select(SCAN_JOB_COLUMNS)
    .eq("id", jobId)
    .maybeSingle();

  if (error) {
    throwDatabaseError(
      "getScanJobById Supabase error:",
      error,
      "Failed to load scan job.",
    );
  }

  return data ? mapRowToScanJob(data as ScanJobRecord) : null;
}

async function diagnoseActorStartFailure(
  client: SupabaseClient,
  jobId: string,
  leaseToken: string,
): Promise<never> {
  const job = await getScanJobById(client, jobId);
  if (!job) {
    throw new ScanJobError("The scan job could not be claimed.", "claim_rejected");
  }

  if (job.leaseToken !== leaseToken) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }

  if (
    job.status === "needs_investigation" ||
    job.status === "succeeded" ||
    job.status === "failed"
  ) {
    throw new ScanJobError(
      "The scan job is not in a valid state to start an Actor run.",
      "claim_rejected",
    );
  }

  if (requiresInvestigationForUnsavedActorStart(job)) {
    throw new ScanJobError(
      "An Actor start was requested but no Run ID was saved. The job needs investigation.",
      "investigation_required",
    );
  }

  if (job.apifyRunId) {
    throw new ScanJobError(
      "A known Apify Run ID must be resumed instead of starting another run.",
      "investigation_required",
    );
  }

  if (job.attemptCount >= job.maxAttempts) {
    throw new ScanJobError(
      "The maximum number of Actor attempts has already been reached.",
      "attempt_limit_reached",
    );
  }

  throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
}

/**
 * Records that an Actor start is about to be requested. The write is one
 * lease-fenced statement: matching token, unexpired lease, no previous
 * start marker, no saved Run ID, and `attempt_count < max_attempts`.
 * `attempt_count` is incremented in that same statement.
 */
export async function recordActorStartRequested(
  client: SupabaseClient,
  input: {
    jobId: string;
    leaseToken: string;
  },
): Promise<ScanJobRow> {
  const { data, error } = await client.rpc("record_scan_job_actor_start", {
    p_job_id: input.jobId,
    p_lease_token: input.leaseToken,
  });

  if (error) {
    throwDatabaseError(
      "recordActorStartRequested Supabase error:",
      error,
      "Failed to record the Actor start request.",
    );
  }

  const row = firstRpcRow(data);
  if (!row) {
    await diagnoseActorStartFailure(client, input.jobId, input.leaseToken);
  }

  return mapRowToScanJob(row as ScanJobRecord);
}

/**
 * Moves a claimed job to `needs_investigation` without completing it, so
 * the unfinished-job unique index continues to block another scan.
 * The same lease-fenced update clears the lease fields.
 */
export async function markScanJobNeedsInvestigation(
  client: SupabaseClient,
  input: {
    jobId: string;
    leaseToken: string;
    lastError: string;
  },
): Promise<ScanJobRow> {
  return updateScanJobWithLease(client, {
    jobId: input.jobId,
    leaseToken: input.leaseToken,
    update: {
      status: "needs_investigation",
      lastError: input.lastError,
      completedAt: null,
    },
  });
}

/**
 * Controlled recovery after a genuine Actor failure. Clears the start
 * marker and Run ID so a later `recordActorStartRequested` can begin the
 * next allowed attempt. Does not change `attempt_count`.
 */
export async function prepareScanJobActorRetry(
  client: SupabaseClient,
  input: {
    jobId: string;
    leaseToken: string;
  },
): Promise<ScanJobRow> {
  const { data, error } = await client.rpc("prepare_scan_job_actor_retry", {
    p_job_id: input.jobId,
    p_lease_token: input.leaseToken,
  });

  if (error) {
    throwDatabaseError(
      "prepareScanJobActorRetry Supabase error:",
      error,
      "Failed to prepare the next Actor attempt.",
    );
  }

  const row = firstRpcRow(data);
  if (!row) {
    throw new ScanJobError("The scan job lease is no longer valid.", "lease_lost");
  }

  return mapRowToScanJob(row);
}

export function unfinishedJobBlocksNewScan(job: ScanJobRow | null): boolean {
  return job != null && isUnfinishedScanJobStatus(job.status);
}
