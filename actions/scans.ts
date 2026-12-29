"use server";

import type {
  CustomerScanStatus,
  ProjectScanStatusResult,
  StartProjectScanResult,
} from "@/lib/scans/customer-scan-status";
import { proxyProjectScanStatus, proxyStartProjectScan } from "@/lib/scans/scan-api-proxy";

export type { StartProjectScanResult, ProjectScanStatusResult };
export type ProjectScanStatus = CustomerScanStatus;

/**
 * Compatibility wrappers. Customer scan start and status now execute on
 * the standalone backend API. These actions only forward the authenticated
 * user token and never write `scan_jobs` inside Next.js.
 */
export async function startProjectScanAction(
  projectId: string,
): Promise<StartProjectScanResult> {
  return proxyStartProjectScan(projectId);
}

export async function getProjectScanStatusAction(
  projectId: string,
): Promise<ProjectScanStatusResult> {
  return proxyProjectScanStatus(projectId);
}
