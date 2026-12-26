-- ============================================================================
-- Stage 5.1.1: scan_jobs processing status
--
-- Adds the unfinished `processing` status for a scan whose Apify scraping
-- and raw-post persistence have completed, but whose Phase 7 / Phase 9
-- work is not yet fully complete.
--
-- Additive and backward-compatible:
--   - Preserves every existing status value.
--   - Does not rewrite historical rows.
--   - Does not convert existing `succeeded` rows.
--   - Does not add diagnostic columns.
--   - Does not change RLS policies or customer grants.
--   - Does not alter protected processing, lead, diagnostic, or sync tables.
--
-- Apply only after explicit approval. Do not run this file from the app.
-- ============================================================================

alter table public.scan_jobs
  drop constraint scan_jobs_status_check;

alter table public.scan_jobs
  add constraint scan_jobs_status_check
  check (status in (
    'accepted', 'leased', 'actor_running', 'retrieving', 'persisting',
    'processing',
    'succeeded', 'failed', 'needs_investigation'
  ));

comment on column public.scan_jobs.status is
  'Scan-job lifecycle status. `processing` means scraping and raw-post persistence have completed, but downstream AI processing is still unfinished. `succeeded` remains terminal overall success.';

-- Expired processing leases must be discoverable by the same recovery
-- index used for other leased in-progress statuses. `accepted` remains
-- omitted because those jobs do not hold a lease.
drop index if exists public.scan_jobs_expired_lease_idx;

create index scan_jobs_expired_lease_idx
  on public.scan_jobs (lease_expires_at)
  where lease_expires_at is not null
    and status in ('leased', 'actor_running', 'retrieving', 'persisting', 'processing');

-- Preserve existing claim behaviour. A saved Apify Run ID keeps the
-- current lifecycle status, including `processing`, so recovery can
-- reclaim an expired processing lease without starting another paid run.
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
    and status in ('accepted', 'leased', 'actor_running', 'retrieving', 'persisting', 'processing')
    and next_attempt_at <= now()
    and (lease_token is null or lease_expires_at < now())
  returning *;
end;
$$;

revoke all on function public.claim_scan_job(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.claim_scan_job(uuid, text, integer) to service_role;
