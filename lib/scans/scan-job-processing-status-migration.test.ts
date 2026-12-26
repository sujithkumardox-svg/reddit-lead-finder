import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migrationPath = path.resolve(
  __dirname,
  "../../supabase/migrations/20261226120000_scan_jobs_processing_status.sql",
);

const originalMigrationPath = path.resolve(
  __dirname,
  "../../supabase/migrations/20261223120000_scan_jobs_and_scraped_reddit_posts.sql",
);

describe("scan_jobs processing-status migration", () => {
  const sql = readFileSync(migrationPath, "utf8");
  const originalSql = readFileSync(originalMigrationPath, "utf8");

  it("preserves every previously accepted status and adds processing", () => {
    for (const status of [
      "accepted",
      "leased",
      "actor_running",
      "retrieving",
      "persisting",
      "succeeded",
      "failed",
      "needs_investigation",
      "processing",
    ]) {
      expect(sql).toContain(`'${status}'`);
    }

    expect(sql).toContain("drop constraint scan_jobs_status_check");
    expect(sql).toContain("add constraint scan_jobs_status_check");
  });

  it("does not rewrite historical rows or convert succeeded jobs", () => {
    expect(sql).not.toMatch(/\bdelete\s+from\s+public\.scan_jobs\b/i);
    expect(sql).not.toMatch(/\btruncate\b/i);
    expect(sql).not.toMatch(/update\s+public\.scan_jobs\s+set\s+status\s*=\s*'/i);
    expect(sql).not.toMatch(/where\s+status\s*=\s*'succeeded'/i);
    expect(sql).toContain("create or replace function public.claim_scan_job");
  });

  it("lets claim_scan_job reclaim expired processing jobs without changing other claim predicates", () => {
    expect(sql).toContain(
      "status in ('accepted', 'leased', 'actor_running', 'retrieving', 'persisting', 'processing')",
    );
    expect(sql).toContain("next_attempt_at <= now()");
    expect(sql).toContain("lease_token is null or lease_expires_at < now()");
    expect(sql).toContain("when apify_run_id is null then 'leased'");
    expect(sql).toContain("else status");
  });

  it("extends the expired-lease index to processing jobs", () => {
    expect(sql).toContain("drop index if exists public.scan_jobs_expired_lease_idx");
    expect(sql).toContain(
      "status in ('leased', 'actor_running', 'retrieving', 'persisting', 'processing')",
    );
  });

  it("does not change RLS, customer grants, diagnostic columns, or protected tables", () => {
    expect(sql).not.toMatch(/create policy|drop policy|enable row level security/i);
    expect(sql).not.toMatch(/grant select/i);
    expect(sql).not.toMatch(/scrape_completed_at|e2e_checked_at/);
    expect(sql).not.toMatch(
      /reddit_phase7_processing|gemini_qualification_queue|scraped_reddit_posts|reddit_leads|sync_logs|diagnostic_scraped_posts_temp/,
    );
    expect(sql).not.toMatch(/drop table|truncate|drop column/i);
  });

  it("leaves the original unfinished-job protection unchanged", () => {
    expect(originalSql).toContain("scan_jobs_one_unfinished_per_project");
    expect(originalSql).toContain("where status not in ('succeeded', 'failed')");
    expect(sql).not.toContain("scan_jobs_one_unfinished_per_project");
  });
});
