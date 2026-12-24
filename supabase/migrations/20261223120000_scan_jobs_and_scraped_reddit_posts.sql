-- ============================================================================
-- Stage 1: Durable Reddit scan-job foundation
--
-- Creates two new shared production tables:
--   - public.scan_jobs
--   - public.scraped_reddit_posts
--
-- This migration does not alter existing tables, indexes, policies, or
-- triggers. It does not insert, update, or delete existing records.
-- Apply only after explicit approval. Do not run this file from the app.
-- ============================================================================

-- CHECK constraints cannot contain subqueries. This immutable helper is the
-- smallest way to reject null, empty, and whitespace-only terms. It does not
-- replace or recreate public.set_updated_at().
create or replace function public.scan_job_terms_are_present(terms text[])
returns boolean
language sql
immutable
as $$
  select terms is not null
    and not exists (
      select 1
      from unnest(terms) as term
      where term is null or btrim(term) = ''
    );
$$;

create table public.scan_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  user_id uuid not null references public.profiles (id) on delete restrict,
  sync_log_id uuid references public.sync_logs (id) on delete set null,
  scan_kind text not null,
  status text not null default 'accepted',
  search_time text not null,
  search_sort text not null,
  keyword_terms text[] not null,
  intent_terms text[] not null,
  pain_terms text[] not null,
  search_terms text[] not null,
  max_charge_usd numeric(10,4) not null,
  scheduled_for timestamptz,
  initiated_at timestamptz not null,
  accepted_at timestamptz not null default now(),
  actor_start_requested_at timestamptz,
  actor_started_at timestamptz,
  completed_at timestamptz,
  attempt_count integer not null default 0,
  max_attempts integer not null,
  next_attempt_at timestamptz not null default now(),
  attempt_history jsonb not null default '[]'::jsonb,
  apify_run_id text,
  apify_dataset_id text,
  actor_status text,
  dataset_offset integer not null default 0,
  dataset_items_seen integer not null default 0,
  posts_persisted integer not null default 0,
  held_post_count integer not null default 0,
  lease_owner text,
  lease_token uuid,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  last_error text,
  customer_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint scan_jobs_kind_check
    check (scan_kind in ('initial', 'daily')),
  constraint scan_jobs_status_check
    check (status in (
      'accepted', 'leased', 'actor_running', 'retrieving', 'persisting',
      'succeeded', 'failed', 'needs_investigation'
    )),
  constraint scan_jobs_kind_config_check
    check (
      (scan_kind = 'initial' and search_time = 'week' and max_attempts = 2 and scheduled_for is null)
      or
      (scan_kind = 'daily' and search_time = 'day' and max_attempts = 5 and scheduled_for is not null)
    ),
  constraint scan_jobs_search_sort_check
    check (search_sort in ('relevance', 'new')),
  constraint scan_jobs_term_counts_check
    check (
      cardinality(keyword_terms) = 13
      and cardinality(intent_terms) = 6
      and cardinality(pain_terms) = 6
      and cardinality(search_terms) = 25
      and search_terms = keyword_terms || intent_terms || pain_terms
    ),
  constraint scan_jobs_term_values_check
    check (
      public.scan_job_terms_are_present(keyword_terms)
      and public.scan_job_terms_are_present(intent_terms)
      and public.scan_job_terms_are_present(pain_terms)
      and public.scan_job_terms_are_present(search_terms)
    ),
  constraint scan_jobs_charge_check
    check (max_charge_usd > 0),
  constraint scan_jobs_attempt_count_check
    check (attempt_count >= 0 and attempt_count <= max_attempts),
  constraint scan_jobs_counters_check
    check (
      dataset_offset >= 0
      and dataset_items_seen >= 0
      and posts_persisted >= 0
      and held_post_count >= 0
    ),
  constraint scan_jobs_attempt_history_check
    check (jsonb_typeof(attempt_history) = 'array'),
  constraint scan_jobs_completed_at_check
    check (
      (status in ('succeeded', 'failed') and completed_at is not null)
      or
      (status not in ('succeeded', 'failed') and completed_at is null)
    )
);

comment on table public.scan_jobs is
  'Durable execution record for one Reddit scan cycle. Stores the accepted 13/6/6/25 search snapshot, budget, retry state, Apify identifiers, dataset progress, and worker lease.';

comment on column public.scan_jobs.actor_start_requested_at is
  'Set immediately before an Actor start call. If this is set and apify_run_id is still null, the job must move to needs_investigation and must not start another paid run.';

comment on column public.scan_jobs.attempt_count is
  'Actor attempts started. 0 means the Actor has not started. Must stay <= max_attempts. A worker must not start another attempt once attempt_count = max_attempts.';

-- One unfinished job per project. needs_investigation is unfinished, so it
-- blocks another scan until an owner resolves the job.
create unique index scan_jobs_one_unfinished_per_project
  on public.scan_jobs (project_id)
  where status not in ('succeeded', 'failed');

create unique index scan_jobs_daily_slot_unique
  on public.scan_jobs (project_id, scheduled_for)
  where scan_kind = 'daily';

create index scan_jobs_dispatch_idx
  on public.scan_jobs (status, next_attempt_at);

create index scan_jobs_expired_lease_idx
  on public.scan_jobs (lease_expires_at)
  where lease_expires_at is not null
    and status in ('leased', 'actor_running', 'retrieving', 'persisting');

create trigger set_scan_jobs_updated_at
  before update on public.scan_jobs
  for each row
  execute function public.set_updated_at();

alter table public.scan_jobs enable row level security;

create policy scan_jobs_select_own
  on public.scan_jobs
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.scan_jobs from anon, authenticated;
-- Customers may read only non-sensitive job status fields. Worker-control
-- columns such as lease_token, last_error, and Apify IDs stay service-role only.
grant select (
  id,
  project_id,
  user_id,
  sync_log_id,
  scan_kind,
  status,
  scheduled_for,
  initiated_at,
  accepted_at,
  completed_at,
  customer_message,
  created_at,
  updated_at
) on table public.scan_jobs to authenticated;
grant all on table public.scan_jobs to service_role;

create table public.scraped_reddit_posts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  user_id uuid not null references public.profiles (id) on delete restrict,
  reddit_item_id text not null,
  reddit_post_id text not null,
  item_type text not null default 'post',
  parent_post_id text,
  subreddit text not null,
  title text not null,
  body text not null,
  author text not null,
  author_id text,
  url text not null,
  permalink text not null,
  score integer,
  num_comments integer,
  item_created_at timestamptz,
  processing_hold_reason text,
  first_scan_job_id uuid references public.scan_jobs (id) on delete set null,
  last_scan_job_id uuid references public.scan_jobs (id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint scraped_reddit_posts_project_item_unique
    unique (project_id, reddit_item_id),
  constraint scraped_reddit_posts_item_id_check
    check (btrim(reddit_item_id) <> ''),
  constraint scraped_reddit_posts_item_type_check
    check (item_type = 'post'),
  constraint scraped_reddit_posts_parent_check
    check (parent_post_id is null),
  constraint scraped_reddit_posts_id_match_check
    check (reddit_post_id = reddit_item_id),
  constraint scraped_reddit_posts_comment_count_check
    check (num_comments is null or num_comments >= 0),
  constraint scraped_reddit_posts_hold_reason_check
    check (processing_hold_reason is null or processing_hold_reason <> ''),
  constraint scraped_reddit_posts_hold_check
    check (
      processing_hold_reason is not null
      or (
        item_created_at is not null
        and score is not null
        and num_comments is not null
      )
    )
);

comment on table public.scraped_reddit_posts is
  'Shared durable store of raw Reddit posts before downstream processing. Backend/service-role access only. Both reddit_item_id and reddit_post_id must be copied from the mapper post.id value.';

comment on column public.scraped_reddit_posts.processing_hold_reason is
  'Set when a post is retained but must not enter Phase 7 or Phase 9. Missing or unparseable item_created_at, or missing score/num_comments, must hold the post. Do not invent timestamps or replace missing numbers with zero.';

comment on column public.scraped_reddit_posts.score is
  'Reddit score when observed. Negative values are valid. Null means the value was missing or invalid.';

comment on column public.scraped_reddit_posts.num_comments is
  'Reddit comment count when observed. Null means the value was missing or invalid. Zero is stored only when Reddit reported zero.';

create index scraped_reddit_posts_project_seen_idx
  on public.scraped_reddit_posts (project_id, last_seen_at desc);

create index scraped_reddit_posts_last_job_idx
  on public.scraped_reddit_posts (last_scan_job_id);

create index scraped_reddit_posts_hold_idx
  on public.scraped_reddit_posts (project_id)
  where processing_hold_reason is not null;

create trigger set_scraped_reddit_posts_updated_at
  before update on public.scraped_reddit_posts
  for each row
  execute function public.set_updated_at();

alter table public.scraped_reddit_posts enable row level security;

revoke all on table public.scraped_reddit_posts from anon, authenticated;
grant all on table public.scraped_reddit_posts to service_role;

-- Worker lease operations use database time and single-statement predicates.
-- These functions are service-role only. They do not start Apify runs.
create or replace function public.claim_scan_job(
  p_job_id uuid,
  p_lease_owner text,
  p_lease_seconds integer default 120
)
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.scan_jobs
  set
    status = case
      when actor_start_requested_at is not null and apify_run_id is null
        then 'needs_investigation'
      when apify_run_id is null then 'leased'
      else status
    end,
    last_error = case
      when actor_start_requested_at is not null and apify_run_id is null
        then 'An Actor start was requested but no Run ID was saved. The job needs investigation.'
      else last_error
    end,
    lease_owner = case
      when actor_start_requested_at is not null and apify_run_id is null then null
      else p_lease_owner
    end,
    lease_token = case
      when actor_start_requested_at is not null and apify_run_id is null then null
      else gen_random_uuid()
    end,
    lease_expires_at = case
      when actor_start_requested_at is not null and apify_run_id is null then null
      else now() + make_interval(secs => greatest(p_lease_seconds, 1))
    end,
    heartbeat_at = case
      when actor_start_requested_at is not null and apify_run_id is null then null
      else now()
    end
  where id = p_job_id
    and status in ('accepted', 'leased', 'actor_running', 'retrieving', 'persisting')
    and next_attempt_at <= now()
    and (lease_token is null or lease_expires_at < now())
  returning *;
end;
$$;

create or replace function public.heartbeat_scan_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer default 120
)
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.scan_jobs
  set
    heartbeat_at = now(),
    lease_expires_at = now() + make_interval(secs => greatest(p_lease_seconds, 1))
  where id = p_job_id
    and lease_token = p_lease_token
    and lease_expires_at >= now()
    and status <> 'needs_investigation'
  returning *;
end;
$$;

create or replace function public.record_scan_job_actor_start(
  p_job_id uuid,
  p_lease_token uuid
)
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.scan_jobs
  set
    actor_start_requested_at = now(),
    attempt_count = attempt_count + 1
  where id = p_job_id
    and lease_token = p_lease_token
    and lease_expires_at >= now()
    and status = 'leased'
    and actor_start_requested_at is null
    and apify_run_id is null
    and attempt_count < max_attempts
  returning *;
end;
$$;

create or replace function public.update_scan_job_with_lease(
  p_job_id uuid,
  p_lease_token uuid,
  p_patch jsonb
)
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_patch ? 'actor_start_requested_at' or p_patch ? 'attempt_count' or p_patch ? 'actor_started_at' then
    raise exception 'ordinary worker updates cannot change Actor-start marker, attempt_count, or actor_started_at';
  end if;

  return query
  update public.scan_jobs
  set
    status = case when p_patch ? 'status' then p_patch->>'status' else status end,
    actor_started_at = case
      when p_patch ? 'apify_run_id'
        and apify_run_id is null
        and nullif(p_patch->>'apify_run_id', '') is not null
        then coalesce(actor_started_at, now())
      else actor_started_at
    end,
    completed_at = case
      when p_patch ? 'completed_at' then (p_patch->>'completed_at')::timestamptz
      else completed_at
    end,
    next_attempt_at = case
      when p_patch ? 'next_attempt_at' then (p_patch->>'next_attempt_at')::timestamptz
      else next_attempt_at
    end,
    attempt_history = case
      when p_patch ? 'attempt_history' then p_patch->'attempt_history'
      else attempt_history
    end,
    apify_run_id = case
      when p_patch ? 'apify_run_id'
        and apify_run_id is null
        and nullif(p_patch->>'apify_run_id', '') is not null
        then p_patch->>'apify_run_id'
      else apify_run_id
    end,
    apify_dataset_id = case
      when p_patch ? 'apify_dataset_id' then p_patch->>'apify_dataset_id'
      else apify_dataset_id
    end,
    actor_status = case
      when p_patch ? 'actor_status' then p_patch->>'actor_status'
      else actor_status
    end,
    dataset_offset = case
      when p_patch ? 'dataset_offset' then (p_patch->>'dataset_offset')::integer
      else dataset_offset
    end,
    dataset_items_seen = case
      when p_patch ? 'dataset_items_seen' then (p_patch->>'dataset_items_seen')::integer
      else dataset_items_seen
    end,
    posts_persisted = case
      when p_patch ? 'posts_persisted' then (p_patch->>'posts_persisted')::integer
      else posts_persisted
    end,
    held_post_count = case
      when p_patch ? 'held_post_count' then (p_patch->>'held_post_count')::integer
      else held_post_count
    end,
    last_error = case
      when p_patch ? 'last_error' then p_patch->>'last_error'
      else last_error
    end,
    customer_message = case
      when p_patch ? 'customer_message' then p_patch->>'customer_message'
      else customer_message
    end,
    lease_owner = case
      when p_patch->>'status' = 'needs_investigation' then null
      else lease_owner
    end,
    lease_token = case
      when p_patch->>'status' = 'needs_investigation' then null
      else lease_token
    end,
    lease_expires_at = case
      when p_patch->>'status' = 'needs_investigation' then null
      else lease_expires_at
    end,
    heartbeat_at = case
      when p_patch->>'status' = 'needs_investigation' then null
      else heartbeat_at
    end
  where id = p_job_id
    and lease_token = p_lease_token
    and lease_expires_at >= now()
    and status <> 'needs_investigation'
    and (
      not (p_patch ? 'apify_run_id')
      or (
        apify_run_id is null
        and nullif(p_patch->>'apify_run_id', '') is not null
      )
      or apify_run_id = p_patch->>'apify_run_id'
    )
  returning *;
end;
$$;

-- Controlled recovery after a genuine Actor failure. Ordinary worker
-- updates cannot clear the start marker or Run ID. This function does not
-- change attempt_count and does not start a paid run.
create or replace function public.prepare_scan_job_actor_retry(
  p_job_id uuid,
  p_lease_token uuid
)
returns setof public.scan_jobs
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.scan_jobs
  set
    status = 'leased',
    actor_start_requested_at = null,
    actor_started_at = null,
    apify_run_id = null,
    apify_dataset_id = null,
    actor_status = null
  where id = p_job_id
    and lease_token = p_lease_token
    and lease_expires_at >= now()
    and status in ('leased', 'actor_running')
    and actor_start_requested_at is not null
    and apify_run_id is not null
    and attempt_count < max_attempts
    and actor_status in ('FAILED', 'TIMED-OUT')
  returning *;
end;
$$;

revoke all on function public.claim_scan_job(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.heartbeat_scan_job(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.record_scan_job_actor_start(uuid, uuid) from public, anon, authenticated;
revoke all on function public.update_scan_job_with_lease(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.prepare_scan_job_actor_retry(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_scan_job(uuid, text, integer) to service_role;
grant execute on function public.heartbeat_scan_job(uuid, uuid, integer) to service_role;
grant execute on function public.record_scan_job_actor_start(uuid, uuid) to service_role;
grant execute on function public.update_scan_job_with_lease(uuid, uuid, jsonb) to service_role;
grant execute on function public.prepare_scan_job_actor_retry(uuid, uuid) to service_role;
