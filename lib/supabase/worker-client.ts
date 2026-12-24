import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const workerStore = new AsyncLocalStorage<SupabaseClient>();

/**
 * Service-role client for the independently executable scan worker.
 * The key stays in the worker environment and is never logged.
 */
export function createWorkerSupabaseClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Missing worker database credentials. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
    );
  }

  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function getWorkerSupabaseClient(): SupabaseClient | null {
  return workerStore.getStore() ?? null;
}

/**
 * Runs Phase 7 / Phase 9 database access with the worker service-role
 * client. Existing scan-button code keeps using the customer JWT path.
 */
export function runWithWorkerSupabaseClient<T>(
  client: SupabaseClient,
  fn: () => Promise<T>,
): Promise<T> {
  return workerStore.run(client, fn);
}
