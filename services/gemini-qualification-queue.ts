import "server-only";

import { isPhase7AuthRejectionCode, Phase7ClaimAuthError } from "@/lib/scans/phase7-claim-error";
import { createClient } from "@/lib/supabase/server";
import type { QualifyRedditCandidateResult } from "@/lib/ai/qualify-reddit-candidate";
import type { MatchingEngineResult } from "@/lib/matching/matching-engine";
import type {
  EnqueueGeminiCandidateInput,
  GeminiQualificationQueueRow,
} from "@/types/gemini-qualification-queue";

/**
 * Data access layer for `gemini_qualification_queue` - the crash-safe
 * database queue Phase 8-qualified Reddit posts/comments are persisted to
 * BEFORE any future Gemini processing. This is the only module allowed to
 * query/mutate that table directly.
 *
 * Deliberately out of scope here: calling Gemini (or any AI provider), and
 * a scheduler/worker loop that repeatedly calls `claimNextPending` -
 * this module only provides the persistence primitives a future worker and
 * recovery process will use.
 */

const QUEUE_COLUMNS =
  "id, project_id, user_id, reddit_item_id, item_type, parent_post_id, subreddit, title, body, matched_text, author, author_id, permalink, reddit_score, num_comments, item_created_at, matched_terms, numerical_score, diversity_bonus, final_score, qualification_reason, status, processing_started_at, attempt_count, error_message, gemini_call_attempted_at, ai_qualified, ai_score, ai_match_type, ai_lead_summary, ai_match_reason, ai_possible_competitor, ai_possible_competitor_reason, ai_provider, ai_model, created_at, updated_at";

/** Visibility timeout `recoverStaleProcessing` uses when the caller doesn't pass one. */
export const DEFAULT_VISIBILITY_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Total claims allowed for a failed row whose Gemini result was never stored.
 * `claimNextPending` increments `attempt_count` on each claim. Reopening a
 * row does not reset that counter, so a row that has already been claimed
 * this many times stays `failed`.
 */
export const MAX_QUALIFICATION_ATTEMPTS = 3;

type QueueRowRecord = {
  id: unknown;
  project_id: unknown;
  user_id: unknown;
  reddit_item_id: unknown;
  item_type: unknown;
  parent_post_id: unknown;
  subreddit: unknown;
  title: unknown;
  body: unknown;
  matched_text: unknown;
  author: unknown;
  author_id: unknown;
  permalink: unknown;
  reddit_score: unknown;
  num_comments: unknown;
  item_created_at: unknown;
  matched_terms: unknown;
  numerical_score: unknown;
  diversity_bonus: unknown;
  final_score: unknown;
  qualification_reason: unknown;
  status: unknown;
  processing_started_at: unknown;
  attempt_count: unknown;
  error_message: unknown;
  gemini_call_attempted_at: unknown;
  ai_qualified: unknown;
  ai_score: unknown;
  ai_match_type: unknown;
  ai_lead_summary: unknown;
  ai_match_reason: unknown;
  ai_possible_competitor: unknown;
  ai_possible_competitor_reason: unknown;
  ai_provider: unknown;
  ai_model: unknown;
  created_at: unknown;
  updated_at: unknown;
};

function mapRowToQueueRow(row: QueueRowRecord): GeminiQualificationQueueRow {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    userId: row.user_id as string,
    redditItemId: row.reddit_item_id as string,
    itemType: row.item_type as GeminiQualificationQueueRow["itemType"],
    parentPostId: row.parent_post_id as string | null,
    subreddit: row.subreddit as string,
    title: row.title as string | null,
    body: row.body as string,
    matchedText: row.matched_text as string,
    author: row.author as string,
    authorId: row.author_id as string | null,
    permalink: row.permalink as string,
    redditScore: row.reddit_score as number,
    numComments: row.num_comments as number | null,
    itemCreatedAt: row.item_created_at as string,
    matchedTerms: row.matched_terms as MatchingEngineResult | null,
    numericalScore: row.numerical_score as number | null,
    diversityBonus: row.diversity_bonus as number | null,
    finalScore: row.final_score as number | null,
    qualificationReason: row.qualification_reason as GeminiQualificationQueueRow["qualificationReason"],
    status: row.status as GeminiQualificationQueueRow["status"],
    processingStartedAt: row.processing_started_at as string | null,
    attemptCount: row.attempt_count as number,
    errorMessage: row.error_message as string | null,
    geminiCallAttemptedAt: row.gemini_call_attempted_at as string | null,
    aiQualified: row.ai_qualified as boolean | null,
    aiScore: row.ai_score as number | null,
    aiMatchType: row.ai_match_type as string | null,
    aiLeadSummary: row.ai_lead_summary as string | null,
    aiMatchReason: row.ai_match_reason as string | null,
    aiPossibleCompetitor: row.ai_possible_competitor as string | null,
    aiPossibleCompetitorReason: row.ai_possible_competitor_reason as string | null,
    aiProvider: row.ai_provider as string | null,
    aiModel: row.ai_model as string | null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/**
 * Persists one Phase 8-qualified Reddit post/comment to the queue, in
 * `pending` status, ready for a future Gemini worker to claim. Must only
 * ever be called for candidates where `evaluateGeminiEligibility` returned
 * `qualifiesForGemini: true` - the caller (the matching handler) is
 * responsible for that check; this function only persists.
 *
 * Duplicate protection relies on the database's
 * `gemini_qualification_queue_project_reddit_item_unique` constraint, not
 * an application-side check. A unique violation (Postgres code `23505`,
 * the same convention used in `services/projects.ts`) means this Reddit
 * item is already queued for this project - that's an expected outcome,
 * not an error, so the scan continues and `null` is returned instead of a
 * duplicate row.
 */
export async function enqueueCandidate(
  input: EnqueueGeminiCandidateInput,
): Promise<GeminiQualificationQueueRow | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .insert({
      project_id: input.projectId,
      user_id: input.userId,
      reddit_item_id: input.redditItemId,
      item_type: input.itemType,
      parent_post_id: input.parentPostId,
      subreddit: input.subreddit,
      title: input.title,
      body: input.body,
      matched_text: input.matchedText,
      author: input.author,
      author_id: input.authorId,
      permalink: input.permalink,
      reddit_score: input.redditScore,
      num_comments: input.numComments,
      item_created_at: input.itemCreatedAt,
      // OLD Phase 7/8 fields - `undefined` for a NEW Phase 7 `LEAD`
      // candidate (see `EnqueueGeminiCandidateInput`'s doc comment),
      // persisted as `null` rather than fabricated. The now-nullable
      // columns/CHECK constraint added by
      // `20260923091000_gemini_qualification_queue_nullable_legacy_fields.sql`
      // make this safe to insert.
      matched_terms: input.matchedTerms ?? null,
      numerical_score: input.numericalScore ?? null,
      diversity_bonus: input.diversityBonus ?? null,
      final_score: input.finalScore ?? null,
      qualification_reason: input.qualificationReason ?? null,
    })
    .select(QUEUE_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505") {
      console.warn(
        `[gemini-qualification-queue] Skipping duplicate candidate ${input.redditItemId} for project ${input.projectId} - already queued.`,
      );
      return null;
    }
    console.error("enqueueCandidate Supabase error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    if (isPhase7AuthRejectionCode(error.code)) {
      throw new Phase7ClaimAuthError(error.code);
    }
    throw new Error("Failed to queue Gemini candidate.");
  }

  return mapRowToQueueRow(data as QueueRowRecord);
}

/**
 * Whether this project already has a Phase 9 queue row for this Reddit
 * item. Scoped to `project_id` so another project's row cannot match.
 * Used when a Phase 7 processing row is reclaimed after a lead was queued
 * but the Phase 7 completion update did not land.
 */
export async function hasQueuedRedditItemForProject(
  projectId: string,
  redditItemId: string,
): Promise<boolean> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .select("id")
    .eq("project_id", projectId)
    .eq("reddit_item_id", redditItemId)
    .maybeSingle();

  if (error) {
    console.error("hasQueuedRedditItemForProject Supabase error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    if (isPhase7AuthRejectionCode(error.code)) {
      throw new Phase7ClaimAuthError(error.code);
    }
    throw new Error("Failed to look up the Phase 9 queue entry.");
  }

  return data !== null;
}

/**
 * Loads this project's Phase 9 queue row for one Reddit item, including
 * the durable status fields recovery needs. Existence alone is not a
 * completion signal.
 */
export async function getQualificationQueueRecordForProject(
  projectId: string,
  redditItemId: string,
): Promise<GeminiQualificationQueueRow | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .select(QUEUE_COLUMNS)
    .eq("project_id", projectId)
    .eq("reddit_item_id", redditItemId)
    .maybeSingle();

  if (error) {
    console.error("getQualificationQueueRecordForProject Supabase error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    if (isPhase7AuthRejectionCode(error.code)) {
      throw new Phase7ClaimAuthError(error.code);
    }
    throw new Error("Failed to look up the Phase 9 queue entry.");
  }

  return data ? mapRowToQueueRow(data as QueueRowRecord) : null;
}

export type Phase9QueueRecoverySnapshot = Pick<
  GeminiQualificationQueueRow,
  "status" | "processingStartedAt" | "attemptCount" | "errorMessage" | "aiScore"
>;

/**
 * Whether an existing Phase 9 queue row still has recoverable work under
 * the established retry rules. A missing row is recoverable because a
 * Phase 7 `lead` still needs to be enqueued. `completed` is the only
 * successful terminal queue status.
 *
 * Failed rows follow `reopenEligibleFailedRows`: stored `ai_score` rows
 * and ordinary failures still under `MAX_QUALIFICATION_ATTEMPTS` are
 * retryable. Ambiguous Gemini-attempt failures and exhausted retries are
 * not auto-recovered. Fresh `processing` rows stay with the active
 * worker; stale `processing` rows are recoverable through
 * `recoverStaleProcessing`.
 */
export function isPhase9QueueWorkRecoverable(
  row: Phase9QueueRecoverySnapshot | null,
  now: Date = new Date(),
  staleTimeoutMs: number = DEFAULT_VISIBILITY_TIMEOUT_MS,
): boolean {
  if (!row) {
    return true;
  }

  if (row.status === "completed") {
    return false;
  }

  if (row.status === "pending") {
    return true;
  }

  if (row.status === "processing") {
    if (!row.processingStartedAt) {
      return true;
    }
    return now.getTime() - Date.parse(row.processingStartedAt) > staleTimeoutMs;
  }

  if (row.status === "failed") {
    if (row.aiScore !== null) {
      return true;
    }
    return Boolean(
      row.errorMessage &&
        row.errorMessage !== AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE &&
        row.attemptCount < MAX_QUALIFICATION_ATTEMPTS,
    );
  }

  return true;
}

/**
 * Claims the oldest `pending` row for Gemini processing: flips it to
 * `processing`, stamps `processing_started_at`, and increments
 * `attempt_count`. Returns `null` if there is nothing pending, or if
 * another worker claimed the same row between the lookup and the claim
 * update (the second `.eq("status", "pending")` below means that race
 * simply yields no update, not a crash or a double-claim).
 *
 * When `projectId` is provided, only that project's pending rows are
 * considered - a first-scan worker must pass it so it never drains
 * another project's queue. Omitting it preserves the existing global
 * claim behavior for a future cross-project worker.
 *
 * Not implemented as a scheduler/loop - a future worker is expected to
 * call this repeatedly on its own schedule.
 */
export async function claimNextPending(
  projectId?: string,
): Promise<GeminiQualificationQueueRow | null> {
  const supabase = await createClient();

  let selectQuery = supabase
    .from("gemini_qualification_queue")
    .select("id, attempt_count")
    .eq("status", "pending");

  if (projectId) {
    selectQuery = selectQuery.eq("project_id", projectId);
  }

  const { data: nextPending, error: selectError } = await selectQuery
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (selectError) {
    console.error("claimNextPending Supabase select error:", {
      message: selectError.message,
      code: selectError.code,
      details: selectError.details,
      hint: selectError.hint,
    });
    throw new Error("Failed to look up the next Gemini candidate.");
  }

  if (!nextPending) {
    return null;
  }

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({
      status: "processing",
      processing_started_at: new Date().toISOString(),
      attempt_count: (nextPending.attempt_count as number) + 1,
    })
    .eq("id", nextPending.id as string)
    .eq("status", "pending")
    .select(QUEUE_COLUMNS)
    .maybeSingle();

  if (error) {
    console.error("claimNextPending Supabase update error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    throw new Error("Failed to claim the next Gemini candidate.");
  }

  if (!data) {
    // Lost the race to another worker between the select and the update.
    return null;
  }

  return mapRowToQueueRow(data as QueueRowRecord);
}

/**
 * Crash-safety PRE-call checkpoint: durably records that a Gemini call is
 * about to be attempted for this exact row - written BEFORE Gemini is ever
 * invoked, one write earlier than `recordGeminiResult` below.
 *
 * The worker (`services/gemini-qualification-worker.ts`) calls this
 * immediately after claiming a fresh candidate (one with no prior
 * recorded result), before calling `qualifyRedditCandidate`/Gemini at all.
 * If the process then crashes/OOMs/is killed at any point up to and
 * including right after Gemini's HTTP response returns but before
 * `recordGeminiResult` commits, this write has already survived, so
 * `recoverStaleProcessing` can tell "Gemini was never attempted" (this
 * column still `null`) apart from "Gemini may already have been called,
 * outcome unknown" (this column set, but no `ai_*` result recorded) - see
 * its doc comment for exactly how that distinction is used.
 *
 * The affected row is read back through the same owner-scoped client.
 * Zero rows is a failure, so the caller does not call Gemini without a
 * durable attempt marker and does not retry the call from this function.
 */
export async function markGeminiCallAttempted(id: string): Promise<void> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({ gemini_call_attempted_at: new Date().toISOString() })
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("markGeminiCallAttempted Supabase error:", {
      message: error?.message ?? "No queue row was updated.",
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw new Error("Failed to record that a Gemini call was attempted.");
  }
}

/**
 * Marks a claimed row as `completed` once a future Gemini worker has
 * finished processing it successfully. Retained indefinitely (MVP
 * retention policy) as an audit trail - never deleted here. The affected
 * row is read back through the same owner-scoped client. Zero rows is a
 * failure, so an unchanged row is not reported as completed.
 */
export async function markCompleted(id: string): Promise<void> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({ status: "completed", error_message: null })
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("markCompleted Supabase error:", {
      message: error?.message ?? "No queue row was updated.",
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw new Error("Failed to mark Gemini candidate as completed.");
  }
}

/**
 * Crash-safety checkpoint: durably records a Gemini qualification result's
 * `ai_*` columns WITHOUT touching `status` or `error_message` - unlike
 * `saveQualificationResult` below, which also marks the row `completed`.
 *
 * The worker (`services/gemini-qualification-worker.ts`) calls this
 * immediately after a Gemini API call succeeds, before doing anything
 * else. That means even if the worker process crashes before
 * `saveQualificationResult`/`markCompleted` ever runs - so the row is left
 * stuck at `status = 'processing'` and is later reset to `pending` by
 * `recoverStaleProcessing` - the fact that Gemini already answered for
 * this exact row is still recoverable from the database: its `ai_score`
 * (and every other `ai_*` column) is already non-null. The worker's
 * `candidateAlreadyHasGeminiResult` check is what actually uses this to
 * skip calling Gemini a second time; this function only provides the
 * durable write that check relies on.
 *
 * The affected row is read back through the same owner-scoped client.
 * Zero rows is a failure. This update does not change `status`, so a
 * missed write cannot reset the row to `pending`.
 */
export async function recordGeminiResult(
  id: string,
  result: QualifyRedditCandidateResult,
): Promise<void> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({
      ai_qualified: result.aiQualified,
      ai_score: result.aiScore,
      ai_match_type: result.aiMatchType,
      ai_lead_summary: result.aiLeadSummary,
      ai_match_reason: result.aiMatchReason,
      ai_possible_competitor: result.aiPossibleCompetitor,
      ai_possible_competitor_reason: result.aiPossibleCompetitorReason,
      ai_provider: result.aiProvider,
      ai_model: result.aiModel,
    })
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("recordGeminiResult Supabase error:", {
      message: error?.message ?? "No queue row was updated.",
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw new Error("Failed to record Gemini qualification result.");
  }
}

/**
 * Persists a Phase 9B Gemini qualification result (`aiQualified`, `aiScore`,
 * `aiMatchType`, `aiLeadSummary`, `aiMatchReason`, `aiPossibleCompetitor`,
 * `aiPossibleCompetitorReason`, plus the `aiProvider`/`aiModel` provenance
 * the service attaches) for a claimed row, and marks it `completed` in the
 * same update. Because both
 * happen in one atomic write, there is never a window where the AI result
 * is saved without the row also being marked successfully completed, or
 * vice versa - satisfying "mark successful only after the result is
 * saved" without needing two separate round trips. The affected row is
 * read back through the same owner-scoped client. Zero rows is a failure,
 * so the caller cannot treat an unchanged row as completed.
 */
export async function saveQualificationResult(
  id: string,
  result: QualifyRedditCandidateResult,
): Promise<void> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({
      ai_qualified: result.aiQualified,
      ai_score: result.aiScore,
      ai_match_type: result.aiMatchType,
      ai_lead_summary: result.aiLeadSummary,
      ai_match_reason: result.aiMatchReason,
      ai_possible_competitor: result.aiPossibleCompetitor,
      ai_possible_competitor_reason: result.aiPossibleCompetitorReason,
      ai_provider: result.aiProvider,
      ai_model: result.aiModel,
      status: "completed",
      error_message: null,
    })
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("saveQualificationResult Supabase error:", {
      message: error?.message ?? "No queue row was updated.",
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw new Error("Failed to save Gemini qualification result.");
  }
}

/**
 * Marks a claimed row as `failed` after a future Gemini worker's
 * processing attempt errors out. The row remains in the database
 * (retained, not deleted). A later project-scoped worker run may reopen
 * it through `reopenEligibleFailedRows` when the row is a stored result
 * or a non-ambiguous qualification failure still under
 * `MAX_QUALIFICATION_ATTEMPTS`. This update itself never sets `status`
 * back to `pending`. The affected row is read back through the same
 * owner-scoped client. Zero rows is a failure.
 */
export async function markFailed(id: string, errorMessage: string): Promise<void> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({ status: "failed", error_message: errorMessage })
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("markFailed Supabase error:", {
      message: error?.message ?? "No queue row was updated.",
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw new Error("Failed to mark Gemini candidate as failed.");
  }
}

/**
 * Puts a claimed row back to `pending` after the Gemini result is already
 * stored but saving the qualified lead failed. Does not clear `ai_*`
 * columns or `gemini_call_attempted_at`, so the next claim reuses the
 * stored result instead of calling Gemini again. Only matches a row that
 * is still `processing`, so a completed row is never reopened.
 */
export async function requeueAfterPersistFailure(id: string, errorMessage: string): Promise<void> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("gemini_qualification_queue")
    .update({
      status: "pending",
      processing_started_at: null,
      error_message: errorMessage,
    })
    .eq("id", id)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("requeueAfterPersistFailure Supabase error:", {
      message: error?.message ?? "No processing row was requeued.",
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw new Error("Failed to requeue the qualified lead for persistence.");
  }
}

/** `recoverStaleProcessing`'s `error_message` for a row it refuses to auto-reset because Gemini may already have been called for it. */
export const AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE =
  "Gemini may have already been called for this candidate before the worker crashed (gemini_call_attempted_at is set, but no ai_* result was recorded). Manual verification is required before any retry - automatically resetting this row to pending could cause a duplicate Gemini API call.";

/**
 * Visibility-timeout style crash recovery for rows still stuck in
 * `processing` whose `processing_started_at` is older than
 * `visibilityTimeoutMs`. Split into two sequential steps so a row whose
 * Gemini call may already have succeeded is never silently retried:
 *
 * 1. Flag as `failed` (never reset to `pending`) any stale row where
 *    `gemini_call_attempted_at` is set but no `ai_*` result was ever
 *    recorded - Gemini may already have answered right before the crash,
 *    and there is no durable way to know either way. `error_message` is
 *    set to `AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE` so this is unambiguous on
 *    inspection. `failed` is the existing, already-safe terminal status -
 *    `claimNextPending` only ever selects `pending` rows and this function
 *    only ever touches `processing` rows, so a `failed` row can never be
 *    automatically reclaimed or retried; a human must act on it. This
 *    applies identically to posts and comments - nothing here depends on
 *    `item_type`.
 * 2. Reset every row still stale-`processing` at this point back to
 *    `pending` (clearing `processing_started_at`) for a normal retry. By
 *    construction (step 1 already ran first), every row reaching this
 *    step is safe: either `gemini_call_attempted_at` was never set
 *    (Gemini was provably never invoked for it), or it was set AND a full
 *    `ai_*` result was already durably recorded by `recordGeminiResult`
 *    (in which case the worker's `candidateAlreadyHasGeminiResult` check
 *    reuses that result instead of calling Gemini again on reclaim).
 *    `attempt_count` is left untouched here - it was already incremented
 *    by the claim that got interrupted.
 *
 * Returns the number of rows reset to `pending` in step 2 only - rows
 * flagged in step 1 are not "recovered" in that sense; they are
 * deliberately left inert pending manual review. Callers decide how/when
 * to invoke this (e.g. at the start of a worker run) - no scheduler is
 * defined here.
 *
 * When `projectId` is provided, both steps only touch that project's
 * rows. Omitting it preserves the existing global recovery behavior.
 */
export async function recoverStaleProcessing(
  visibilityTimeoutMs: number = DEFAULT_VISIBILITY_TIMEOUT_MS,
  projectId?: string,
): Promise<number> {
  const supabase = await createClient();
  const cutoff = new Date(Date.now() - visibilityTimeoutMs).toISOString();

  let flagQuery = supabase
    .from("gemini_qualification_queue")
    .update({ status: "failed", error_message: AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE })
    .eq("status", "processing")
    .lt("processing_started_at", cutoff)
    .not("gemini_call_attempted_at", "is", null)
    .is("ai_score", null);

  if (projectId) {
    flagQuery = flagQuery.eq("project_id", projectId);
  }

  const { data: flagged, error: flagError } = await flagQuery.select("id");

  if (flagError) {
    console.error("recoverStaleProcessing Supabase error (flagging ambiguous Gemini attempts):", {
      message: flagError.message,
      code: flagError.code,
      details: flagError.details,
      hint: flagError.hint,
    });
    throw new Error("Failed to flag ambiguous Gemini candidates for manual review.");
  }

  if ((flagged ?? []).length > 0) {
    console.warn(
      `[gemini-qualification-queue] Flagged ${flagged!.length} stale candidate(s) for manual review - Gemini may have already been called for them before a crash. Not auto-retried.`,
    );
  }

  let resetQuery = supabase
    .from("gemini_qualification_queue")
    .update({ status: "pending", processing_started_at: null })
    .eq("status", "processing")
    .lt("processing_started_at", cutoff);

  if (projectId) {
    resetQuery = resetQuery.eq("project_id", projectId);
  }

  const { data, error } = await resetQuery.select("id");

  if (error) {
    console.error("recoverStaleProcessing Supabase error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    throw new Error("Failed to recover stale Gemini candidates.");
  }

  return (data ?? []).length;
}

export type ReopenedFailedRows = {
  storedResults: number;
  retryableFailures: number;
};

/**
 * Reopens eligible `failed` rows for one project so the next user-started
 * scan can finish them. Called after `recoverStaleProcessing`.
 *
 * The only durable "do not retry" classification already stored on a row
 * is `AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE`. Ordinary qualification and
 * enrichment exceptions are stored as their own error text, with
 * `ai_score` still null, because `recordGeminiResult` did not run. This
 * function uses that existing distinction. It does not classify error
 * text any further.
 *
 * Case A: `ai_score` is already stored. The row returns to `pending` with
 * `ai_*` and `gemini_call_attempted_at` untouched, so the worker reuses
 * the result and does not call Gemini. The attempt cap does not apply:
 * reopening does not spend another provider call.
 *
 * Case B: `ai_score` is null, `error_message` is present and is not the
 * ambiguous-crash sentinel, and `attempt_count` is still below
 * `MAX_QUALIFICATION_ATTEMPTS`. The row returns to `pending` without
 * resetting `attempt_count`. The normal claim path may call Gemini again.
 * `neq` does not match a null `error_message`, so a failed row with no
 * recorded reason stays failed.
 *
 * Both updates require `status = failed` and this `project_id`. A row
 * another scan already moved off `failed` matches nothing. Ambiguous
 * rows are not updated.
 */
export async function reopenEligibleFailedRows(projectId: string): Promise<ReopenedFailedRows> {
  const supabase = await createClient();
  const reopen = {
    status: "pending" as const,
    processing_started_at: null,
  };

  const { data: storedRows, error: storedError } = await supabase
    .from("gemini_qualification_queue")
    .update(reopen)
    .eq("project_id", projectId)
    .eq("status", "failed")
    .not("ai_score", "is", null)
    .select("id");

  if (storedError) {
    console.error("reopenEligibleFailedRows Supabase error (stored results):", {
      message: storedError.message,
      code: storedError.code,
      details: storedError.details,
      hint: storedError.hint,
    });
    throw new Error("Failed to reopen stored Gemini results.");
  }

  const { data: retryableRows, error: retryableError } = await supabase
    .from("gemini_qualification_queue")
    .update(reopen)
    .eq("project_id", projectId)
    .eq("status", "failed")
    .is("ai_score", null)
    .neq("error_message", AMBIGUOUS_GEMINI_ATTEMPT_MESSAGE)
    .lt("attempt_count", MAX_QUALIFICATION_ATTEMPTS)
    .select("id");

  if (retryableError) {
    console.error("reopenEligibleFailedRows Supabase error (retryable failures):", {
      message: retryableError.message,
      code: retryableError.code,
      details: retryableError.details,
      hint: retryableError.hint,
    });
    throw new Error("Failed to reopen retryable qualification failures.");
  }

  const storedResults = (storedRows ?? []).length;
  const retryableFailures = (retryableRows ?? []).length;
  if (storedResults > 0 || retryableFailures > 0) {
    console.warn(
      `[gemini-qualification-queue] Reopened ${storedResults} stored-result row(s) and ${retryableFailures} retryable failure(s) for project ${projectId}.`,
    );
  }

  return { storedResults, retryableFailures };
}

/**
 * How many Gemini queue rows this project has created at or after
 * `sinceIso`. Used to infer first-scan "scanning" vs "Scoring leads"
 * without adding a new status column.
 */
export async function countProjectQueueRowsSince(
  projectId: string,
  sinceIso: string,
): Promise<number> {
  const supabase = await createClient();

  const { count, error } = await supabase
    .from("gemini_qualification_queue")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId)
    .gte("created_at", sinceIso);

  if (error) {
    console.error("countProjectQueueRowsSince Supabase error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    throw new Error("Failed to count Gemini queue rows.");
  }

  return count ?? 0;
}
