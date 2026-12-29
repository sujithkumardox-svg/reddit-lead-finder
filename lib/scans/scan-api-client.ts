import type {
  ProjectScanStatusResult,
  StartProjectScanResult,
} from "@/lib/scans/customer-scan-status";
import { createClient } from "@/lib/supabase/client";

export const SCAN_API_NOT_CONFIGURED_MESSAGE =
  "Scan service is not configured. Please try again later.";
const MISSING_API_URL = SCAN_API_NOT_CONFIGURED_MESSAGE;

export function isScanApiConfigurationError(error: string | null | undefined): boolean {
  return error === SCAN_API_NOT_CONFIGURED_MESSAGE;
}
const MISSING_SESSION = "You must be signed in to start a scan.";
const STATUS_SIGNED_OUT = "You must be signed in to view scan status.";

export function readScanApiBaseUrl(
  value: string | undefined = process.env.NEXT_PUBLIC_API_BASE_URL,
): string | null {
  const baseUrl = value?.trim() ?? "";
  if (!baseUrl) {
    return null;
  }
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

async function readAccessToken(): Promise<string | null> {
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

async function scanApiRequest<T>(
  path: string,
  init: { method: "GET" | "POST"; signedOutError: string; failureError: string },
): Promise<T | { ok: false; error: string; retryable?: boolean }> {
  const baseUrl = readScanApiBaseUrl();
  if (!baseUrl) {
    return { ok: false, error: MISSING_API_URL };
  }

  const accessToken = await readAccessToken();
  if (!accessToken) {
    return { ok: false, error: init.signedOutError };
  }

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    });
    const payload = (await response.json()) as T | { ok: false; error: string; retryable?: boolean };
    return payload;
  } catch {
    return {
      ok: false,
      error: init.failureError,
      retryable: true,
    };
  }
}

export async function startProjectScanRequest(projectId: string): Promise<StartProjectScanResult> {
  const result = await scanApiRequest<StartProjectScanResult>(
    `/api/projects/${encodeURIComponent(projectId)}/scan/run`,
    {
      method: "POST",
      signedOutError: MISSING_SESSION,
      failureError: "The scan could not be started. Please try again.",
    },
  );
  if ("ok" in result) {
    return result;
  }
  return { ok: false, error: "The scan could not be started. Please try again." };
}

export async function getProjectScanStatusRequest(
  projectId: string,
): Promise<ProjectScanStatusResult> {
  const result = await scanApiRequest<ProjectScanStatusResult>(
    `/api/projects/${encodeURIComponent(projectId)}/scan/status`,
    {
      method: "GET",
      signedOutError: STATUS_SIGNED_OUT,
      failureError: "Scan status could not be loaded. Please try again.",
    },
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
