import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { evaluateScrapedRedditPostHold } from "@/lib/scans/scraped-reddit-post-hold";

const migrationPath = path.resolve(
  __dirname,
  "../../supabase/migrations/20261224161600_scraped_reddit_posts_nullable_score_hold_check.sql",
);

describe("scraped_reddit_posts hold-check migration", () => {
  const sql = readFileSync(migrationPath, "utf8");

  it("replaces only scraped_reddit_posts_hold_check", () => {
    expect(sql).toContain("drop constraint scraped_reddit_posts_hold_check");
    expect(sql).toContain("add constraint scraped_reddit_posts_hold_check");
    expect(sql).not.toMatch(/drop table|alter column|drop policy|create policy|create or replace function/i);
  });

  it("allows NULL score and num_comments when a creation timestamp is present", () => {
    expect(sql).toContain("processing_hold_reason is not null");
    expect(sql).toContain("or item_created_at is not null");
    expect(sql).not.toMatch(/score is not null/);
    expect(sql).not.toMatch(/num_comments is not null/);
  });
});

describe("hold decisions that the updated constraint must allow", () => {
  const completePost = {
    mapperPostId: "t3_abc123",
    score: 12,
    numComments: 4,
    createdAt: "2026-12-22T10:00:00.000Z",
  };

  it("does not hold a post solely because score or comment count is NULL", () => {
    expect(
      evaluateScrapedRedditPostHold({ ...completePost, score: null }).processingHoldReason,
    ).toBeNull();
    expect(
      evaluateScrapedRedditPostHold({ ...completePost, numComments: null }).processingHoldReason,
    ).toBeNull();
  });

  it("still holds a post when creation time is missing or a required number is invalid", () => {
    expect(
      evaluateScrapedRedditPostHold({ ...completePost, createdAt: "" }).processingHoldReason,
    ).toBe("missing_created_at");
    expect(
      evaluateScrapedRedditPostHold({ ...completePost, score: 1.5 }).processingHoldReason,
    ).toBe("invalid_score");
    expect(
      evaluateScrapedRedditPostHold({ ...completePost, numComments: -1 }).processingHoldReason,
    ).toBe("invalid_num_comments");
  });
});
