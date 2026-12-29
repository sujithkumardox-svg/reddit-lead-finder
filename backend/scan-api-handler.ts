import { scanApiErrorStatus } from "@/lib/scans/scan-api";
import { authenticateBackendScanRequest } from "@/lib/backend/scan-api-auth";
import {
  corsHeaders,
  corsHeadersForRequestOrigin,
  decideCorsOrigin,
} from "@/lib/backend/scan-api-cors";
import { runWithScanAccessToken } from "@/lib/supabase/scan-client";
import { createWorkerSupabaseClient } from "@/lib/supabase/worker-client";
import { getProjectScanData } from "@/services/projects";
import {
  getOwnedProjectScanStatus,
  startOwnedProjectScan,
} from "@/services/customer-scan-operations";

export type ScanApiHttpResult = {
  status: number;
  headers: Record<string, string>;
  body: unknown;
};

const SCAN_RUN_PATH = /^\/api\/projects\/([^/]+)\/scan\/run\/?$/;
const SCAN_STATUS_PATH = /^\/api\/projects\/([^/]+)\/scan\/status\/?$/;
const HEALTH_PATH = /^\/health\/?$/;

function jsonResult(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): ScanApiHttpResult {
  return {
    status,
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body,
  };
}

export function scanApiInternalError(origin?: string | null): ScanApiHttpResult {
  return jsonResult(
    500,
    { ok: false, error: "The scan service could not complete this request." },
    corsHeadersForRequestOrigin(origin),
  );
}

export async function handleScanApiRequest(input: {
  method: string;
  url: string;
  origin?: string | null;
  authorization?: string | null;
}): Promise<ScanApiHttpResult> {
  const method = input.method.toUpperCase();
  const pathname = new URL(input.url, "http://scan-api.local").pathname;

  if (HEALTH_PATH.test(pathname) && (method === "GET" || method === "OPTIONS")) {
    const headers = corsHeadersForRequestOrigin(input.origin);
    if (method === "OPTIONS") {
      return { status: 204, headers, body: null };
    }
    return jsonResult(200, { ok: true, status: "ok" }, headers);
  }

  const cors = decideCorsOrigin(input.origin);
  if (!cors.ok) {
    return jsonResult(cors.status, { ok: false, error: cors.error });
  }

  const headers = corsHeaders(cors.origin);

  if (method === "OPTIONS") {
    return { status: 204, headers, body: null };
  }

  const runMatch = SCAN_RUN_PATH.exec(pathname);
  const statusMatch = SCAN_STATUS_PATH.exec(pathname);

  if (runMatch && method === "POST") {
    const projectId = decodeURIComponent(runMatch[1] ?? "");
    const auth = await authenticateBackendScanRequest(input.authorization, "start");
    if (!auth.ok) {
      return jsonResult(scanApiErrorStatus(auth.error), { ok: false, error: auth.error }, headers);
    }

    const project = await runWithScanAccessToken(auth.accessToken, () =>
      getProjectScanData(auth.userId, projectId),
    );
    if (!project) {
      return jsonResult(404, { ok: false, error: "Project not found." }, headers);
    }

    const result = await runWithScanAccessToken(auth.accessToken, () =>
      startOwnedProjectScan({
        userId: auth.userId,
        projectId,
        serviceClient: createWorkerSupabaseClient(),
      }),
    );
    return jsonResult(result.ok ? 200 : scanApiErrorStatus(result.error), result, headers);
  }

  if (statusMatch && method === "GET") {
    const projectId = decodeURIComponent(statusMatch[1] ?? "");
    const auth = await authenticateBackendScanRequest(input.authorization, "status");
    if (!auth.ok) {
      return jsonResult(
        scanApiErrorStatus(auth.error),
        { ok: false, error: auth.error, retryable: auth.retryable },
        headers,
      );
    }

    const result = await runWithScanAccessToken(auth.accessToken, () =>
      getOwnedProjectScanStatus({
        userId: auth.userId,
        projectId,
        userClient: auth.userClient,
      }),
    );
    return jsonResult(result.ok ? 200 : scanApiErrorStatus(result.error), result, headers);
  }

  return jsonResult(404, { ok: false, error: "Not found." }, headers);
}
