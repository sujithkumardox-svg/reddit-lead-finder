import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { runWithWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import {
  getQualificationQueueRecordForProject,
  hasQueuedRedditItemForProject,
  isPhase9QueueWorkRecoverable,
} from "@/services/gemini-qualification-queue";
import { runGeminiQualificationWorker } from "@/services/gemini-qualification-worker";
import { getProjectScanData } from "@/services/projects";
import { getPhase7ProcessingRecord } from "@/services/reddit-phase7-processing";
import { runPhase7RelevanceFilter } from "@/services/reddit-phase7-relevance-filter";
import { buildPhase7ProjectContext } from "@/services/reddit-scan-matching-handler";
import {
  ELIGIBLE_SCRAPED_POST_PAGE_SIZE,
  listEligibleScrapedRedditPosts,
  listEligibleScrapedRedditPostsPage,
  mapScrapedRedditPostToRedditPostItem,
  type EligibleScrapedRedditPostCursor,
} from "@/services/scraped-reddit-posts";
import type { ScanJobRow } from "@/types/scan-jobs";

export class ScrapedRedditPhase7HandoffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScrapedRedditPhase7HandoffError";
  }
}

export type ScrapedRedditPhase7HandoffResult = {
  eligibleCount: number;
  handedOffCount: number;
};

async function assertDurablePhase7Handoff(
  projectId: string,
  redditItemId: string,
): Promise<void> {
  const record = await getPhase7ProcessingRecord(projectId, redditItemId);
  if (!record) {
    throw new ScrapedRedditPhase7HandoffError(
      `Phase 7 handoff for ${redditItemId} was not durably saved.`,
    );
  }

  if (record.status !== "completed") {
    throw new ScrapedRedditPhase7HandoffError(
      `Phase 7 handoff for ${redditItemId} is not complete.`,
    );
  }

  if (record.outcome === "lead") {
    const queued = await hasQueuedRedditItemForProject(projectId, redditItemId);
    if (!queued) {
      throw new ScrapedRedditPhase7HandoffError(
        `Phase 9 queue handoff for ${redditItemId} was not durably saved.`,
      );
    }
  }
}

/**
 * Sends eligible persisted raw posts through the existing Phase 7 entry
 * point, then drains that project's existing Phase 9 worker. Held posts
 * stay in `scraped_reddit_posts` and are not classified.
 */
export async function handoffEligibleScrapedPostsToPhase7(
  client: SupabaseClient,
  input: {
    userId: string;
    projectId: string;
  },
): Promise<ScrapedRedditPhase7HandoffResult> {
  return runWithWorkerSupabaseClient(client, async () => {
    const scanData = await getProjectScanData(input.userId, input.projectId);
    if (!scanData || scanData.id !== input.projectId) {
      throw new ScrapedRedditPhase7HandoffError("Project not found.");
    }

    const eligible = await listEligibleScrapedRedditPosts(client, {
      projectId: input.projectId,
      userId: input.userId,
    });
    const posts = eligible.map(mapScrapedRedditPostToRedditPostItem);

    await runPhase7RelevanceFilter(
      input.userId,
      input.projectId,
      buildPhase7ProjectContext(scanData),
      posts,
    );

    for (const post of posts) {
      await assertDurablePhase7Handoff(input.projectId, post.id);
    }

    await runGeminiQualificationWorker({ projectId: input.projectId });

    return {
      eligibleCount: posts.length,
      handedOffCount: posts.length,
    };
  });
}

export async function handoffScanJobPostsToPhase7(
  client: SupabaseClient,
  job: Pick<ScanJobRow, "userId" | "projectId">,
): Promise<ScrapedRedditPhase7HandoffResult> {
  return handoffEligibleScrapedPostsToPhase7(client, {
    userId: job.userId,
    projectId: job.projectId,
  });
}

/**
 * Recovers eligible raw posts whose Phase 7 handoff did not finish.
 * Existing Phase 7 claim/dedup rules skip posts that already have a
 * durable processing row.
 */
async function postNeedsHandoff(
  projectId: string,
  redditItemId: string,
): Promise<boolean> {
  const record = await getPhase7ProcessingRecord(projectId, redditItemId);
  if (!record || record.status !== "completed") {
    return true;
  }
  if (record.outcome === "lead") {
    const queueRow = await getQualificationQueueRecordForProject(projectId, redditItemId);
    return isPhase9QueueWorkRecoverable(queueRow);
  }
  return false;
}

export async function recoverPendingScrapedPostHandoffs(
  client: SupabaseClient,
): Promise<number> {
  return runWithWorkerSupabaseClient(client, async () => {
    const groups = new Map<string, { userId: string; projectId: string }>();
    let cursor: EligibleScrapedRedditPostCursor | null = null;

    while (true) {
      const page = await listEligibleScrapedRedditPostsPage(client, {
        cursor,
        pageSize: ELIGIBLE_SCRAPED_POST_PAGE_SIZE,
      });

      for (const post of page.posts) {
        if (await postNeedsHandoff(post.projectId, post.redditItemId)) {
          groups.set(`${post.projectId}:${post.userId}`, {
            userId: post.userId,
            projectId: post.projectId,
          });
        }
      }

      if (!page.nextCursor) {
        break;
      }
      if (
        cursor &&
        cursor.firstSeenAt === page.nextCursor.firstSeenAt &&
        cursor.id === page.nextCursor.id
      ) {
        throw new ScrapedRedditPhase7HandoffError(
          "Phase 7 recovery pagination did not advance.",
        );
      }
      cursor = page.nextCursor;
    }

    let recovered = 0;
    for (const group of groups.values()) {
      await handoffEligibleScrapedPostsToPhase7(client, group);
      recovered += 1;
    }
    return recovered;
  });
}
