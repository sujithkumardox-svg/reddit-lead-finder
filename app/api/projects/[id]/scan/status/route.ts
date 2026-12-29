import { NextResponse } from "next/server";

import { scanApiErrorStatus } from "@/lib/scans/scan-api";
import { proxyProjectScanStatus } from "@/lib/scans/scan-api-proxy";

export const runtime = "nodejs";

/**
 * Compatibility route. Forwards the authenticated user token to the
 * standalone backend API. Does not execute the scan pipeline.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await context.params;
  const result = await proxyProjectScanStatus(projectId);

  if (!result.ok) {
    return NextResponse.json(result, { status: scanApiErrorStatus(result.error) });
  }

  return NextResponse.json(result);
}
