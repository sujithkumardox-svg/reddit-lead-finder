import { describe, expect, it } from "vitest";

import { scanApiErrorStatus } from "@/lib/scans/scan-api";

describe("scanApiErrorStatus", () => {
  it("maps authentication, ownership, and rate-limit errors to HTTP statuses", () => {
    expect(scanApiErrorStatus("You must be signed in to start a scan.")).toBe(401);
    expect(scanApiErrorStatus("You must be signed in to view scan status.")).toBe(401);
    expect(scanApiErrorStatus("Authentication is temporarily rate limited. Please try again.")).toBe(
      429,
    );
    expect(scanApiErrorStatus("Project not found.")).toBe(404);
    expect(scanApiErrorStatus("The scan could not be started. Please try again.")).toBe(400);
  });
});
