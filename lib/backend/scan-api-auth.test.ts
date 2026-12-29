import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: { getUser },
  })),
}));

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({
    url: "https://example.supabase.co",
    anonKey: "publishable-key",
  }),
}));

import {
  authenticateBackendScanRequest,
  readBearerToken,
} from "@/lib/backend/scan-api-auth";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("backend scan API authentication", () => {
  it("reads a Bearer token and ignores other authorization schemes", () => {
    expect(readBearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(readBearerToken("Basic abc")).toBeNull();
    expect(readBearerToken(null)).toBeNull();
  });

  it("rejects a missing token", async () => {
    await expect(authenticateBackendScanRequest(null, "start")).resolves.toEqual({
      ok: false,
      error: "You must be signed in to start a scan.",
    });
    expect(getUser).not.toHaveBeenCalled();
  });

  it("rejects an invalid or expired access token", async () => {
    getUser.mockResolvedValueOnce({
      data: { user: null },
      error: { status: 401, message: "invalid JWT" },
    });

    await expect(
      authenticateBackendScanRequest("Bearer expired-token", "status"),
    ).resolves.toEqual({
      ok: false,
      error: "You must be signed in to view scan status.",
    });
  });

  it("returns the verified user id from Supabase Auth", async () => {
    getUser.mockResolvedValueOnce({
      data: { user: { id: "user-1" } },
      error: null,
    });

    const result = await authenticateBackendScanRequest("Bearer valid-token", "start");
    expect(result).toMatchObject({ ok: true, userId: "user-1", accessToken: "valid-token" });
    expect(getUser).toHaveBeenCalledWith("valid-token");
  });
});
