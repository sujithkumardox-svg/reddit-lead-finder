import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/services/scan-job-e2e-verification", () => ({
  initialScanHasDurableE2ESuccess: vi.fn(),
}));

import { initialScanHasDurableE2ESuccess } from "@/services/scan-job-e2e-verification";
import {
  ScanJobError,
  claimScanJob,
  createDailyScanJob,
  createInitialScanJob,
  getLatestCustomerScanJob,
  getScanJobById,
  heartbeatScanJob,
  markScanJobNeedsInvestigation,
  recordActorStartRequested,
  updateScanJobWithLease,
} from "@/services/scan-jobs";

const mockedDurableE2E = vi.mocked(initialScanHasDurableE2ESuccess);

type Row = Record<string, unknown>;

const MOCK_NOW = "2026-12-23T12:00:00.000Z";

function numbered(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);
}

function ownedProject(overrides: Row = {}): Row {
  return {
    id: "project-1",
    user_id: "user-1",
    keywords: numbered("keyword", 13),
    intent_phrases: numbered("intent", 6),
    pain_phrases: numbered("pain", 6),
    ...overrides,
  };
}

function addSeconds(iso: string, seconds: number): string {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString();
}

function createMemoryClient(seed?: {
  projects?: Row[];
  scanJobs?: Row[];
  syncLogs?: Row[];
  now?: string;
}): SupabaseClient {
  const projects = [...(seed?.projects ?? [ownedProject()])];
  const scanJobs = [...(seed?.scanJobs ?? [])];
  const syncLogs = [...(seed?.syncLogs ?? [])];
  const now = seed?.now ?? MOCK_NOW;
  let lock = Promise.resolve();

  function withLock<T>(fn: () => T): Promise<T> {
    const run = lock.then(fn, fn);
    lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function tableRows(table: string): Row[] {
    if (table === "projects") return projects;
    if (table === "sync_logs") return syncLogs;
    return scanJobs;
  }

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let action: "select" | "insert" | "update" = "select";
    let payload: Row | null = null;

    const applyFilters = () => tableRows(table).filter((row) => filters.every((filter) => filter(row)));

    const chain: Record<string, unknown> = {
      select: () => chain,
      insert: (value: Row) => {
        action = "insert";
        payload = value;
        return chain;
      },
      update: (value: Row) => {
        action = "update";
        payload = value;
        return chain;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return chain;
      },
      not: (column: string, operator: string, value: unknown) => {
        if (operator === "in") {
          const list = String(value)
            .replace(/[()]/g, "")
            .split(",")
            .map((item) => item.trim());
          filters.push((row) => !list.includes(String(row[column])));
        }
        return chain;
      },
      maybeSingle: async () => execute(true),
      single: async () => execute(true),
      order: () => chain,
      limit: () => chain,
      then: (
        resolve: (value: { data: unknown; error: unknown }) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => execute(false).then(resolve, reject),
    };

    async function execute(single: boolean) {
      if (action === "insert" && payload) {
        const unfinished = scanJobs.find(
          (job) =>
            job.project_id === payload?.project_id &&
            job.status !== "succeeded" &&
            job.status !== "failed",
        );
        if (unfinished) {
          return {
            data: null,
            error: {
              code: "23505",
              message: "duplicate key value violates unique constraint \"scan_jobs_one_unfinished_per_project\"",
            },
          };
        }

        if (payload.scan_kind === "daily") {
          const slotTaken = scanJobs.find(
            (job) =>
              job.project_id === payload?.project_id &&
              job.scan_kind === "daily" &&
              job.scheduled_for === payload?.scheduled_for,
          );
          if (slotTaken) {
            return {
              data: null,
              error: {
                code: "23505",
                message: "duplicate key value violates unique constraint \"scan_jobs_daily_slot_unique\"",
              },
            };
          }
        }

        const inserted = {
          id: `job-${scanJobs.length + 1}`,
          created_at: now,
          updated_at: now,
          actor_start_requested_at: null,
          actor_started_at: null,
          completed_at: null,
          apify_run_id: null,
          apify_dataset_id: null,
          actor_status: null,
          lease_owner: null,
          lease_token: null,
          lease_expires_at: null,
          heartbeat_at: null,
          last_error: null,
          customer_message: null,
          ...payload,
        };
        scanJobs.push(inserted);
        return { data: inserted, error: null };
      }

      const matched = applyFilters();
      if (single) {
        if (matched.length > 1) {
          return { data: null, error: { message: "multiple rows" } };
        }
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null };
    }

    return chain;
  }

  async function rpc(fn: string, args: Record<string, unknown>) {
    return withLock(() => {
      const job = scanJobs.find((row) => row.id === args.p_job_id);
      if (!job) {
        return { data: [], error: null };
      }

      if (fn === "claim_scan_job") {
        const claimable = ["accepted", "leased", "actor_running", "retrieving", "persisting", "processing"];
        const leaseExpired =
          job.lease_token == null ||
          (job.lease_expires_at != null && String(job.lease_expires_at) < now);
        if (
          !claimable.includes(String(job.status)) ||
          String(job.next_attempt_at) > now ||
          !leaseExpired
        ) {
          return { data: [], error: null };
        }

        if (job.actor_start_requested_at != null && job.apify_run_id == null) {
          job.status = "needs_investigation";
          job.last_error =
            "An Actor start was requested but no Run ID was saved. The job needs investigation.";
          job.lease_owner = null;
          job.lease_token = null;
          job.lease_expires_at = null;
          job.heartbeat_at = null;
        } else {
          job.lease_owner = args.p_lease_owner;
          job.lease_token = `lease-${Math.random().toString(16).slice(2)}`;
          job.lease_expires_at = addSeconds(now, Number(args.p_lease_seconds ?? 120));
          job.heartbeat_at = now;
          if (job.apify_run_id == null) {
            job.status = "leased";
          }
        }
        return { data: [{ ...job }], error: null };
      }

      const leaseValid =
        job.lease_token === args.p_lease_token &&
        job.lease_expires_at != null &&
        String(job.lease_expires_at) >= now;

      if (fn === "heartbeat_scan_job") {
        if (!leaseValid || job.status === "needs_investigation") {
          return { data: [], error: null };
        }
        job.heartbeat_at = now;
        job.lease_expires_at = addSeconds(now, Number(args.p_lease_seconds ?? 120));
        return { data: [{ ...job }], error: null };
      }

      if (fn === "record_scan_job_actor_start") {
        if (
          !leaseValid ||
          job.status !== "leased" ||
          job.actor_start_requested_at != null ||
          job.apify_run_id != null ||
          Number(job.attempt_count) >= Number(job.max_attempts)
        ) {
          return { data: [], error: null };
        }
        job.actor_start_requested_at = now;
        job.actor_started_at = now;
        job.attempt_count = Number(job.attempt_count) + 1;
        return { data: [{ ...job }], error: null };
      }

      if (fn === "update_scan_job_with_lease") {
        if (!leaseValid || job.status === "needs_investigation") {
          return { data: [], error: null };
        }
        const patch = (args.p_patch ?? {}) as Row;
        if (
          "actor_start_requested_at" in patch ||
          "attempt_count" in patch ||
          "actor_started_at" in patch
        ) {
          return {
            data: null,
            error: { message: "ordinary worker updates cannot change Actor-start marker, attempt_count, or actor_started_at" },
          };
        }
        if ("apify_run_id" in patch) {
          const nextRunId = patch.apify_run_id;
          if (job.apify_run_id != null && nextRunId !== job.apify_run_id) {
            return { data: [], error: null };
          }
          if (job.apify_run_id == null && (nextRunId == null || nextRunId === "")) {
            return { data: [], error: null };
          }
        }
        Object.assign(job, patch);
        if (patch.status === "needs_investigation") {
          job.lease_owner = null;
          job.lease_token = null;
          job.lease_expires_at = null;
          job.heartbeat_at = null;
        }
        return { data: [{ ...job }], error: null };
      }

      if (fn === "prepare_scan_job_actor_retry") {
        if (
          !leaseValid ||
          !["leased", "actor_running"].includes(String(job.status)) ||
          job.actor_start_requested_at == null ||
          job.apify_run_id == null ||
          Number(job.attempt_count) >= Number(job.max_attempts) ||
          !["FAILED", "TIMED-OUT", "ABORTED"].includes(String(job.actor_status))
        ) {
          return { data: [], error: null };
        }
        job.status = "leased";
        job.actor_start_requested_at = null;
        job.actor_started_at = null;
        job.apify_run_id = null;
        job.apify_dataset_id = null;
        job.actor_status = null;
        return { data: [{ ...job }], error: null };
      }

      return { data: null, error: { message: `unknown rpc ${fn}` } };
    });
  }

  return { from, rpc } as unknown as SupabaseClient;
}

function acceptedJob(overrides: Row = {}): Row {
  return {
    id: "job-1",
    project_id: "project-1",
    user_id: "user-1",
    sync_log_id: null,
    scan_kind: "initial",
    status: "accepted",
    search_time: "week",
    search_sort: "relevance",
    keyword_terms: numbered("keyword", 13),
    intent_terms: numbered("intent", 6),
    pain_terms: numbered("pain", 6),
    search_terms: [
      ...numbered("keyword", 13),
      ...numbered("intent", 6),
      ...numbered("pain", 6),
    ],
    max_charge_usd: 0.4,
    scheduled_for: null,
    initiated_at: MOCK_NOW,
    accepted_at: MOCK_NOW,
    actor_start_requested_at: null,
    actor_started_at: null,
    completed_at: null,
    attempt_count: 0,
    max_attempts: 2,
    next_attempt_at: "2026-12-23T11:00:00.000Z",
    attempt_history: [],
    apify_run_id: null,
    apify_dataset_id: null,
    actor_status: null,
    dataset_offset: 0,
    dataset_items_seen: 0,
    posts_persisted: 0,
    held_post_count: 0,
    lease_owner: null,
    lease_token: null,
    lease_expires_at: null,
    heartbeat_at: null,
    last_error: null,
    customer_message: null,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
    ...overrides,
  };
}

const createInput = {
  userId: "user-1",
  projectId: "project-1",
};

const originalEnv = {
  REDDIT_SEARCH_SORT: process.env.REDDIT_SEARCH_SORT,
  APIFY_INITIAL_SCAN_MAX_COST_USD: process.env.APIFY_INITIAL_SCAN_MAX_COST_USD,
  APIFY_DAILY_SCAN_MAX_COST_USD: process.env.APIFY_DAILY_SCAN_MAX_COST_USD,
};

describe("scan job repository", () => {
  let client: SupabaseClient;

  beforeEach(() => {
    client = createMemoryClient();
    mockedDurableE2E.mockReset();
    mockedDurableE2E.mockResolvedValue(true);
    delete process.env.REDDIT_SEARCH_SORT;
    delete process.env.APIFY_INITIAL_SCAN_MAX_COST_USD;
    delete process.env.APIFY_DAILY_SCAN_MAX_COST_USD;
  });

  afterEach(() => {
    process.env.REDDIT_SEARCH_SORT = originalEnv.REDDIT_SEARCH_SORT;
    process.env.APIFY_INITIAL_SCAN_MAX_COST_USD = originalEnv.APIFY_INITIAL_SCAN_MAX_COST_USD;
    process.env.APIFY_DAILY_SCAN_MAX_COST_USD = originalEnv.APIFY_DAILY_SCAN_MAX_COST_USD;
  });

  it("creates an initial job with the exact project snapshot and initial configuration", async () => {
    const job = await createInitialScanJob(client, createInput);

    expect(job.scanKind).toBe("initial");
    expect(job.searchTime).toBe("week");
    expect(job.maxAttempts).toBe(2);
    expect(job.scheduledFor).toBeNull();
    expect(job.searchSort).toBe("relevance");
    expect(job.keywordTerms).toHaveLength(13);
    expect(job.searchTerms).toHaveLength(25);
    expect(job.maxChargeUsd).toBe(0.4);
    expect(job.attemptCount).toBe(0);
  });

  it("resolves search sort and charge from environment configuration", async () => {
    process.env.REDDIT_SEARCH_SORT = "new";
    process.env.APIFY_INITIAL_SCAN_MAX_COST_USD = "0.55";

    const job = await createInitialScanJob(client, createInput);
    expect(job.searchSort).toBe("new");
    expect(job.maxChargeUsd).toBe(0.55);
  });

  it("creates a daily job with day window, five attempts, and the scheduled slot", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "succeeded",
          completed_at: MOCK_NOW,
        }),
      ],
    });

    const job = await createDailyScanJob(client, {
      ...createInput,
      scheduledFor: "2026-12-24T00:00:00.000Z",
    });

    expect(job.scanKind).toBe("daily");
    expect(job.searchTime).toBe("day");
    expect(job.maxAttempts).toBe(5);
    expect(job.maxChargeUsd).toBe(0.25);
    expect(job.scheduledFor).toBe("2026-12-24T00:00:00.000Z");
  });

  it("rejects job creation when the caller does not own the project", async () => {
    await expect(
      createInitialScanJob(client, { ...createInput, userId: "other-user" }),
    ).rejects.toMatchObject({ code: "project_not_found" });
  });

  it("rejects a supplied sync_log_id that belongs to another project or user", async () => {
    client = createMemoryClient({
      syncLogs: [{ id: "sync-1", project_id: "project-2", user_id: "user-1" }],
    });

    await expect(
      createInitialScanJob(client, { ...createInput, syncLogId: "sync-1" }),
    ).rejects.toMatchObject({ code: "sync_log_mismatch" });
  });

  it("accepts a supplied sync_log_id that belongs to the same project and user", async () => {
    client = createMemoryClient({
      syncLogs: [{ id: "sync-1", project_id: "project-1", user_id: "user-1" }],
    });

    const job = await createInitialScanJob(client, { ...createInput, syncLogId: "sync-1" });
    expect(job.syncLogId).toBe("sync-1");
  });

  it("rejects a second unfinished job for the same project", async () => {
    await createInitialScanJob(client, createInput);

    await expect(createInitialScanJob(client, createInput)).rejects.toMatchObject({
      code: "unfinished_job_exists",
    });
  });

  it("does not permit a new scan while a job is in needs_investigation", async () => {
    client = createMemoryClient({
      scanJobs: [acceptedJob({ status: "needs_investigation" })],
    });

    await expect(createInitialScanJob(client, createInput)).rejects.toMatchObject({
      code: "needs_investigation",
    });
  });

  it("does not permit a new scan while a job is still processing", async () => {
    client = createMemoryClient({
      scanJobs: [acceptedJob({ status: "processing", apify_run_id: "run-1" })],
    });

    await expect(createInitialScanJob(client, createInput)).rejects.toMatchObject({
      code: "unfinished_job_exists",
    });
  });

  it("keeps project isolation when another project has a processing job", async () => {
    client = createMemoryClient({
      projects: [ownedProject(), ownedProject({ id: "project-2" })],
      scanJobs: [
        acceptedJob({
          id: "job-other",
          project_id: "project-2",
          status: "processing",
          apify_run_id: "run-2",
        }),
      ],
    });

    const job = await createInitialScanJob(client, createInput);
    expect(job.projectId).toBe("project-1");
    expect(job.status).toBe("accepted");
  });

  it("rejects a daily job when durable E2E completion cannot be established", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "succeeded",
          completed_at: MOCK_NOW,
          apify_run_id: "run-1",
          apify_dataset_id: "dataset-1",
          actor_status: "SUCCEEDED",
        }),
      ],
    });
    mockedDurableE2E.mockResolvedValue(false);

    await expect(
      createDailyScanJob(client, {
        ...createInput,
        scheduledFor: "2026-12-24T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "initial_scan_required" });
  });

  it("rejects a daily job when E2E verification fails", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "succeeded",
          completed_at: MOCK_NOW,
          apify_run_id: "run-1",
          apify_dataset_id: "dataset-1",
          actor_status: "SUCCEEDED",
        }),
      ],
    });
    mockedDurableE2E.mockRejectedValue(new Error("phase 7 lookup failed"));

    await expect(
      createDailyScanJob(client, {
        ...createInput,
        scheduledFor: "2026-12-24T00:00:00.000Z",
      }),
    ).rejects.toThrow(/phase 7 lookup failed/);
  });

  it("rejects a daily job before the initial scan has succeeded", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "processing",
          apify_run_id: "run-1",
          actor_status: "SUCCEEDED",
          posts_persisted: 8,
        }),
      ],
    });

    await expect(
      createDailyScanJob(client, {
        ...createInput,
        scheduledFor: "2026-12-24T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "initial_scan_required" });
  });

  it("reports a daily scheduled-slot conflict separately from an unfinished job", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "succeeded",
          completed_at: MOCK_NOW,
        }),
        acceptedJob({
          id: "job-2",
          scan_kind: "daily",
          status: "succeeded",
          search_time: "day",
          max_attempts: 5,
          scheduled_for: "2026-12-24T00:00:00.000Z",
          completed_at: MOCK_NOW,
        }),
      ],
    });

    await expect(
      createDailyScanJob(client, {
        ...createInput,
        scheduledFor: "2026-12-24T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "daily_slot_exists" });
  });

  it("rejects job creation when the stored project terms are not a valid 13/6/6 snapshot", async () => {
    client = createMemoryClient({
      projects: [ownedProject({ keywords: numbered("keyword", 12) })],
    });

    await expect(createInitialScanJob(client, createInput)).rejects.toThrow(/exactly 13 terms/);
  });

  it("claims an eligible job and writes a lease token", async () => {
    client = createMemoryClient({ scanJobs: [acceptedJob()] });

    const claimed = await claimScanJob(client, {
      jobId: "job-1",
      leaseOwner: "worker-a",
    });

    expect(claimed.status).toBe("leased");
    expect(claimed.leaseOwner).toBe("worker-a");
    expect(claimed.leaseToken).toEqual(expect.any(String));
    expect(claimed.leaseExpiresAt).toBe("2026-12-23T12:02:00.000Z");
  });

  it("rejects a claim when next_attempt_at is still in the future", async () => {
    client = createMemoryClient({
      scanJobs: [acceptedJob({ next_attempt_at: "2026-12-23T13:00:00.000Z" })],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-a" }),
    ).rejects.toMatchObject({ code: "claim_rejected" });
  });

  it("recovers a job whose lease has expired", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_owner: "worker-a",
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:59:00.000Z",
        }),
      ],
    });

    const claimed = await claimScanJob(client, {
      jobId: "job-1",
      leaseOwner: "worker-b",
    });

    expect(claimed.leaseOwner).toBe("worker-b");
    expect(claimed.leaseToken).not.toBe("old-token");
  });

  it("does not claim a job that still has a live lease", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_owner: "worker-a",
          lease_token: "live-token",
          lease_expires_at: "2026-12-23T12:01:00.000Z",
        }),
      ],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" }),
    ).rejects.toBeInstanceOf(ScanJobError);
  });

  it("reclaims an expired processing job and preserves processing status", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "processing",
          apify_run_id: "run-1",
          apify_dataset_id: "dataset-1",
          actor_status: "SUCCEEDED",
          lease_owner: "worker-a",
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:50:00.000Z",
        }),
      ],
    });

    const claimed = await claimScanJob(client, {
      jobId: "job-1",
      leaseOwner: "worker-b",
    });

    expect(claimed.status).toBe("processing");
    expect(claimed.leaseOwner).toBe("worker-b");
    expect(claimed.leaseToken).not.toBe("old-token");
    expect(claimed.apifyRunId).toBe("run-1");
    expect(claimed.completedAt).toBeNull();
  });

  it("does not claim a processing job that still has a live lease", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "processing",
          apify_run_id: "run-1",
          lease_owner: "worker-a",
          lease_token: "live-token",
          lease_expires_at: "2026-12-23T12:01:00.000Z",
        }),
      ],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" }),
    ).rejects.toMatchObject({ code: "claim_rejected" });
  });

  it("reads the latest customer scan job using only customer-visible status fields", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "processing",
          apify_run_id: "run-1",
        }),
      ],
    });

    const latest = await getLatestCustomerScanJob(client, "user-1", "project-1");
    expect(latest?.id).toBe("job-1");
    expect(latest?.status).toBe("processing");
    expect(latest).not.toHaveProperty("leaseToken");
  });

  it("does not rewrite a historical succeeded job when reading it", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "succeeded",
          completed_at: MOCK_NOW,
          apify_run_id: "run-1",
        }),
      ],
    });

    const job = await getScanJobById(client, "job-1");
    expect(job?.status).toBe("succeeded");
    expect(job?.completedAt).toBe(MOCK_NOW);
  });

  it("maps a processing status without treating it as needs_investigation", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "processing",
          apify_run_id: "run-1",
        }),
      ],
    });

    const job = await getScanJobById(client, "job-1");
    expect(job?.status).toBe("processing");
  });

  it("preserves actor_running status when reclaiming a job that already has a Run ID", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "actor_running",
          apify_run_id: "run-1",
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:50:00.000Z",
        }),
      ],
    });

    const claimed = await claimScanJob(client, {
      jobId: "job-1",
      leaseOwner: "worker-b",
    });

    expect(claimed.status).toBe("actor_running");
    expect(claimed.apifyRunId).toBe("run-1");
  });

  it("preserves retrieving status when recovering a job with a saved Run ID", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "retrieving",
          apify_run_id: "run-1",
          apify_dataset_id: "dataset-1",
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:50:00.000Z",
        }),
      ],
    });

    const claimed = await claimScanJob(client, {
      jobId: "job-1",
      leaseOwner: "worker-b",
    });

    expect(claimed.status).toBe("retrieving");
    expect(claimed.apifyDatasetId).toBe("dataset-1");
  });

  it("moves a claimed unsaved Actor start to needs_investigation", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          actor_start_requested_at: "2026-12-23T11:50:00.000Z",
          apify_run_id: null,
          attempt_count: 1,
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:50:00.000Z",
        }),
      ],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" }),
    ).rejects.toMatchObject({ code: "investigation_required" });

    const job = await getScanJobById(client, "job-1");
    expect(job?.status).toBe("needs_investigation");
    expect(job?.completedAt).toBeNull();
    expect(job?.leaseOwner).toBeNull();
    expect(job?.leaseToken).toBeNull();
    expect(job?.leaseExpiresAt).toBeNull();
    expect(job?.heartbeatAt).toBeNull();
  });

  it("rejects a worker update that does not present the current lease token", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    await expect(
      updateScanJobWithLease(client, {
        jobId: "job-1",
        leaseToken: "stale-token",
        update: { datasetOffset: 10 },
      }),
    ).rejects.toMatchObject({ code: "lease_lost" });
  });

  it("rejects a stale worker update after lease expiry and reclaim", async () => {
    const scanJobs = [
      acceptedJob({
        status: "leased",
        lease_owner: "worker-a",
        lease_token: "old-token",
        lease_expires_at: "2026-12-23T11:59:00.000Z",
      }),
    ];
    client = createMemoryClient({ scanJobs });

    const reclaimed = await claimScanJob(client, {
      jobId: "job-1",
      leaseOwner: "worker-b",
    });

    await expect(
      updateScanJobWithLease(client, {
        jobId: "job-1",
        leaseToken: "old-token",
        update: { datasetOffset: 10 },
      }),
    ).rejects.toMatchObject({ code: "lease_lost" });

    const updated = await updateScanJobWithLease(client, {
      jobId: "job-1",
      leaseToken: reclaimed.leaseToken as string,
      update: { datasetOffset: 10 },
    });
    expect(updated.datasetOffset).toBe(10);
  });

  it("accepts a worker update that presents the current lease token", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    const updated = await updateScanJobWithLease(client, {
      jobId: "job-1",
      leaseToken: "current-token",
      update: { datasetOffset: 10 },
    });

    expect(updated.datasetOffset).toBe(10);
  });

  it("records an Actor start request once and increments attempt_count", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    const started = await recordActorStartRequested(client, {
      jobId: "job-1",
      leaseToken: "current-token",
    });

    expect(started.attemptCount).toBe(1);
    expect(started.actorStartRequestedAt).toBe(MOCK_NOW);
  });

  it("allows only one concurrent Actor-start recording for the same lease", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    const results = await Promise.allSettled([
      recordActorStartRequested(client, { jobId: "job-1", leaseToken: "current-token" }),
      recordActorStartRequested(client, { jobId: "job-1", leaseToken: "current-token" }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const job = await getScanJobById(client, "job-1");
    expect(job?.attemptCount).toBe(1);
    expect(job?.actorStartRequestedAt).toBe(MOCK_NOW);
    expect(job?.status).toBe("leased");
  });

  it("refuses to record another Actor start after the maximum attempts", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          attempt_count: 2,
          max_attempts: 2,
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    await expect(
      recordActorStartRequested(client, {
        jobId: "job-1",
        leaseToken: "current-token",
      }),
    ).rejects.toMatchObject({ code: "attempt_limit_reached" });
  });

  it("refuses to start another Actor run when a start was recorded without a saved Run ID", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          actor_start_requested_at: "2026-12-23T11:50:00.000Z",
          apify_run_id: null,
          attempt_count: 1,
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    await expect(
      recordActorStartRequested(client, {
        jobId: "job-1",
        leaseToken: "current-token",
      }),
    ).rejects.toMatchObject({ code: "investigation_required" });
  });

  it("extends a live lease on heartbeat and rejects a stale token", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:01:00.000Z",
        }),
      ],
    });

    const beat = await heartbeatScanJob(client, {
      jobId: "job-1",
      leaseToken: "current-token",
    });
    expect(beat.leaseExpiresAt).toBe("2026-12-23T12:02:00.000Z");

    await expect(
      heartbeatScanJob(client, {
        jobId: "job-1",
        leaseToken: "other-token",
      }),
    ).rejects.toMatchObject({ code: "lease_lost" });
  });

  it("does not let an ordinary worker update clear the Actor-start marker", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          actor_start_requested_at: MOCK_NOW,
          attempt_count: 1,
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    const { error } = await client.rpc("update_scan_job_with_lease", {
      p_job_id: "job-1",
      p_lease_token: "current-token",
      p_patch: { actor_start_requested_at: null },
    });
    expect(error).toBeTruthy();

    const job = await getScanJobById(client, "job-1");
    expect(job?.actorStartRequestedAt).toBe(MOCK_NOW);
  });

  it("does not let an ordinary worker update decrease attempt_count", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          attempt_count: 1,
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    const { error } = await client.rpc("update_scan_job_with_lease", {
      p_job_id: "job-1",
      p_lease_token: "current-token",
      p_patch: { attempt_count: 0 },
    });
    expect(error).toBeTruthy();

    const job = await getScanJobById(client, "job-1");
    expect(job?.attemptCount).toBe(1);
  });

  it("does not let an ordinary worker update clear or overwrite an existing Run ID", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "actor_running",
          apify_run_id: "run-1",
          actor_start_requested_at: MOCK_NOW,
          attempt_count: 1,
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    await expect(
      updateScanJobWithLease(client, {
        jobId: "job-1",
        leaseToken: "current-token",
        update: { apifyRunId: "run-2" },
      }),
    ).rejects.toMatchObject({ code: "lease_lost" });

    const cleared = await client.rpc("update_scan_job_with_lease", {
      p_job_id: "job-1",
      p_lease_token: "current-token",
      p_patch: { apify_run_id: null },
    });
    expect(cleared.data).toEqual([]);

    const job = await getScanJobById(client, "job-1");
    expect(job?.apifyRunId).toBe("run-1");
  });

  it("rejects Actor-start recording for needs_investigation, succeeded, and failed jobs", async () => {
    for (const status of ["needs_investigation", "succeeded", "failed"] as const) {
      client = createMemoryClient({
        scanJobs: [
          acceptedJob({
            status,
            completed_at: status === "needs_investigation" ? null : MOCK_NOW,
            lease_token: "current-token",
            lease_expires_at: "2026-12-23T12:02:00.000Z",
          }),
        ],
      });

      await expect(
        recordActorStartRequested(client, {
          jobId: "job-1",
          leaseToken: "current-token",
        }),
      ).rejects.toBeInstanceOf(ScanJobError);
    }
  });

  it("permits Actor-start recording for a leased job with no Run ID", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    const started = await recordActorStartRequested(client, {
      jobId: "job-1",
      leaseToken: "current-token",
    });
    expect(started.attemptCount).toBe(1);
    expect(started.status).toBe("leased");
  });

  it("does not permit a second paid start after a crash during unsaved-start recovery", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          actor_start_requested_at: "2026-12-23T11:50:00.000Z",
          apify_run_id: null,
          attempt_count: 1,
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:50:00.000Z",
        }),
      ],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" }),
    ).rejects.toMatchObject({ code: "investigation_required" });

    const recovered = await getScanJobById(client, "job-1");
    expect(recovered?.status).toBe("needs_investigation");
    expect(recovered?.actorStartRequestedAt).toBe("2026-12-23T11:50:00.000Z");
    expect(recovered?.attemptCount).toBe(1);

    await expect(
      recordActorStartRequested(client, {
        jobId: "job-1",
        leaseToken: recovered?.leaseToken as string,
      }),
    ).rejects.toBeInstanceOf(ScanJobError);
  });

  it("keeps unsaved-start recovery lease-token fenced", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          actor_start_requested_at: "2026-12-23T11:50:00.000Z",
          apify_run_id: null,
          attempt_count: 1,
          lease_token: "live-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" }),
    ).rejects.toMatchObject({ code: "claim_rejected" });

    const job = await getScanJobById(client, "job-1");
    expect(job?.status).toBe("leased");
    expect(job?.leaseToken).toBe("live-token");
  });

  it("prevents a stale worker from changing protected Actor-start fields after reclaim", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          actor_start_requested_at: MOCK_NOW,
          apify_run_id: "run-1",
          attempt_count: 1,
          lease_token: "old-token",
          lease_expires_at: "2026-12-23T11:59:00.000Z",
        }),
      ],
    });

    await claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" });

    const staleMarker = await client.rpc("update_scan_job_with_lease", {
      p_job_id: "job-1",
      p_lease_token: "old-token",
      p_patch: { actor_start_requested_at: null },
    });
    expect(staleMarker.error || (Array.isArray(staleMarker.data) && staleMarker.data.length === 0)).toBeTruthy();

    const job = await getScanJobById(client, "job-1");
    expect(job?.actorStartRequestedAt).toBe(MOCK_NOW);
    expect(job?.apifyRunId).toBe("run-1");
    expect(job?.attemptCount).toBe(1);
  });

  it("clears lease fields when marking a job needs_investigation", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "leased",
          lease_owner: "worker-a",
          lease_token: "current-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
          heartbeat_at: MOCK_NOW,
        }),
      ],
    });

    const investigated = await markScanJobNeedsInvestigation(client, {
      jobId: "job-1",
      leaseToken: "current-token",
      lastError: "manual investigation",
    });

    expect(investigated.status).toBe("needs_investigation");
    expect(investigated.leaseOwner).toBeNull();
    expect(investigated.leaseToken).toBeNull();
    expect(investigated.leaseExpiresAt).toBeNull();
    expect(investigated.heartbeatAt).toBeNull();
  });

  it("does not heartbeat or update an investigation job", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "needs_investigation",
          actor_start_requested_at: MOCK_NOW,
          attempt_count: 1,
          lease_token: "leftover-token",
          lease_expires_at: "2026-12-23T12:02:00.000Z",
        }),
      ],
    });

    await expect(
      heartbeatScanJob(client, { jobId: "job-1", leaseToken: "leftover-token" }),
    ).rejects.toMatchObject({ code: "lease_lost" });

    await expect(
      updateScanJobWithLease(client, {
        jobId: "job-1",
        leaseToken: "leftover-token",
        update: { datasetOffset: 4 },
      }),
    ).rejects.toMatchObject({ code: "lease_lost" });
  });

  it("does not reclaim an investigation job or allow another paid Actor start", async () => {
    client = createMemoryClient({
      scanJobs: [
        acceptedJob({
          status: "needs_investigation",
          actor_start_requested_at: MOCK_NOW,
          apify_run_id: null,
          attempt_count: 1,
        }),
      ],
    });

    await expect(
      claimScanJob(client, { jobId: "job-1", leaseOwner: "worker-b" }),
    ).rejects.toMatchObject({ code: "claim_rejected" });

    await expect(
      recordActorStartRequested(client, {
        jobId: "job-1",
        leaseToken: "any-token",
      }),
    ).rejects.toBeInstanceOf(ScanJobError);

    const job = await getScanJobById(client, "job-1");
    expect(job?.status).toBe("needs_investigation");
    expect(job?.actorStartRequestedAt).toBe(MOCK_NOW);
    expect(job?.attemptCount).toBe(1);
  });
});
