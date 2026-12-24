import { afterEach, describe, expect, it } from "vitest";

import {
  createWorkerSupabaseClient,
  getWorkerSupabaseClient,
  runWithWorkerSupabaseClient,
} from "@/lib/supabase/worker-client";

const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

afterEach(() => {
  if (originalUrl === undefined) {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  } else {
    process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
  }
  if (originalKey === undefined) {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  } else {
    process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
  }
});

describe("createWorkerSupabaseClient", () => {
  it("fails closed when the service-role key is missing", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    expect(() => createWorkerSupabaseClient()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("does not include the service-role key in the missing-credentials error", () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-secret";

    try {
      createWorkerSupabaseClient();
      throw new Error("expected missing credentials");
    } catch (error) {
      expect(String(error)).not.toContain("service-role-secret");
    }
  });
});

describe("runWithWorkerSupabaseClient", () => {
  it("exposes the worker client only inside the worker context", async () => {
    const client = { from: () => undefined } as never;
    expect(getWorkerSupabaseClient()).toBeNull();

    await runWithWorkerSupabaseClient(client, async () => {
      expect(getWorkerSupabaseClient()).toBe(client);
    });

    expect(getWorkerSupabaseClient()).toBeNull();
  });
});
