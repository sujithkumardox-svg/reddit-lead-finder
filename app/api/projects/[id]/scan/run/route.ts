import { NextResponse } from "next/server";

import { scanApiErrorStatus } from "@/lib/scans/scan-api";
import { proxyStartProjectScan } from "@/lib/scans/scan-api-proxy";

export const runtime = "nodejs";

/**
 * Compatibility route. Forwards the authenticated user token to the
 * standalone backend API. Does not create scan jobs inside Next.js.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await context.params;
  const result = await proxyStartProjectScan(projectId);

  if (!result.ok) {
    return NextResponse.json(result, { status: scanApiErrorStatus(result.error) });
  }

  return NextResponse.json(result);
}
