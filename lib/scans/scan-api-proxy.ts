import "server-only";

import { createClient } from "@/lib/supabase/server";
import { readScanApiBaseUrl } from "@/lib/scans/scan-api-client";
import type {
  ProjectScanStatusResult,
  StartProjectScanResult,
} from "@/lib/scans/customer-scan-status";

async function readServerAccessToken(): Promise<string | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

async function proxyScanApi<T>(
  path: string,
  method: "GET" | "POST",
  signedOutError: string,
): Promise<T | { ok: false; error: string; retryable?: boolean }> {
  const baseUrl = readScanApiBaseUrl();
  if (!baseUrl) {
    return { ok: false, error: "Scan service is not configured. Please try again later." };
  }

  const accessToken = await readServerAccessToken();
  if (!accessToken) {
    return { ok: false, error: signedOutError };
  }

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    });
    return (await response.json()) as T;
  } catch {
    return {
      ok: false,
      error: "Scan status could not be loaded. Please try again.",
      retryable: true,
    };
  }
}

export async function proxyStartProjectScan(projectId: string): Promise<StartProjectScanResult> {
  const result = await proxyScanApi<StartProjectScanResult>(
    `/api/projects/${encodeURIComponent(projectId)}/scan/run`,
    "POST",
    "You must be signed in to start a scan.",
  );
  if ("ok" in result) {
    return result;
  }
  return { ok: false, error: "The scan could not be started. Please try again." };
}

export async function proxyProjectScanStatus(
  projectId: string,
): Promise<ProjectScanStatusResult> {
  const result = await proxyScanApi<ProjectScanStatusResult>(
    `/api/projects/${encodeURIComponent(projectId)}/scan/status`,
    "GET",
    "You must be signed in to view scan status.",
  );
  if ("ok" in result) {
    return result;
  }
  return {
    ok: false,
    error: "Scan status could not be loaded. Please try again.",
    retryable: true,
  };
}
