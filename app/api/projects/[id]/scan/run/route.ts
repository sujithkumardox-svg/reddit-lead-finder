import { NextResponse } from "next/server";

import { startProjectScanAction } from "@/actions/scans";

export const runtime = "nodejs";

/**
 * Customer-facing scan start. Creates a durable initial scan job and
 * returns immediately. The independent worker executes the job.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await context.params;
  const result = await startProjectScanAction(projectId);

  if (!result.ok) {
    const status = result.error.includes("signed in")
      ? 401
      : result.error.includes("rate limited")
        ? 429
        : result.error === "Project not found."
          ? 404
          : 400;
    return NextResponse.json(result, { status });
  }

  return NextResponse.json(result);
}
