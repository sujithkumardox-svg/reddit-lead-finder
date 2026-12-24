-- ============================================================================
-- Stage 3 correction: allow NULL score / num_comments without a processing hold
--
-- Forward-only. Does not rewrite existing rows, columns, indexes, RLS
-- policies, RPC functions, or protected tables.
--
-- Replaces only public.scraped_reddit_posts_hold_check.
--
-- Locked decision:
--   - NULL score is valid and does not require a hold.
--   - NULL num_comments is valid and does not require a hold.
--   - A post with no hold reason must still have a creation timestamp.
--   - Missing or unparseable item_created_at remains a hold condition in
--     application logic; this constraint requires the hold reason whenever
--     item_created_at is NULL.
--
-- Apply only after explicit approval. Do not run this file from the app.
-- ============================================================================

alter table public.scraped_reddit_posts
  drop constraint scraped_reddit_posts_hold_check;

alter table public.scraped_reddit_posts
  add constraint scraped_reddit_posts_hold_check
  check (
    processing_hold_reason is not null
    or item_created_at is not null
  );
