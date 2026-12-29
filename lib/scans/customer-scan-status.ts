import type { CustomerScanStatusSource } from "@/lib/scans/scan-progress";
import type { ScanJobKind, ScanJobStatus } from "@/types/scan-jobs";
import type { ScanProgressStage } from "@/types/sync-logs";

export type CustomerScanStatus = {
  stage: ScanProgressStage;
  jobStatus: ScanJobStatus | null;
  scanKind: ScanJobKind | null;
  scanJobId: string | null;
  /**
   * Compatibility field. Historical scans use the `sync_logs` id. Newly
   * created durable jobs may not have a `sync_logs` row, so this can be
   * the `scan_jobs` id. Prefer `scanJobId` when `source` is `scan_job`.
   */
  syncLogId: string | null;
  source: CustomerScanStatusSource | null;
  leadsFound: number;
  errorMessage: string | null;
  dashboardPath: string | null;
  initiatedAt: string | null;
};

export type StartProjectScanResult =
  | { ok: true; scanJobId: string; syncLogId: string }
  | { ok: false; error: string };

export type ProjectScanStatusResult =
  | { ok: true; data: CustomerScanStatus }
  | { ok: false; error: string; retryable?: boolean };
