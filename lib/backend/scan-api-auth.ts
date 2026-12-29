import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { isTransientAuthRateLimit } from "@/lib/supabase/auth-retry";
import { getSupabaseEnv } from "@/lib/supabase/env";

export type BackendScanAuth =
  | { ok: true; userId: string; accessToken: string; userClient: SupabaseClient }
  | { ok: false; error: string; retryable?: boolean };

const START_SIGNED_OUT = "You must be signed in to start a scan.";
const STATUS_SIGNED_OUT = "You must be signed in to view scan status.";
const RATE_LIMITED = "Authentication is temporarily rate limited. Please try again.";

export function readBearerToken(authorizationHeader: string | null | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

export function createBackendAnonClient(): SupabaseClient {
  const { url, anonKey } = getSupabaseEnv();
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function createBackendUserClient(accessToken: string): SupabaseClient {
  const { url, anonKey } = getSupabaseEnv();
  return createClient(url, anonKey, {
    accessToken: async () => accessToken,
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Validates a Bearer access token with Supabase Auth. The user id comes
 * only from the verified token, never from the request body or query.
 */
export async function authenticateBackendScanRequest(
  authorizationHeader: string | null | undefined,
  purpose: "start" | "status",
): Promise<BackendScanAuth> {
  const signedOut = purpose === "start" ? START_SIGNED_OUT : STATUS_SIGNED_OUT;
  const accessToken = readBearerToken(authorizationHeader);
  if (!accessToken) {
    return { ok: false, error: signedOut };
  }

  const authClient = createBackendAnonClient();
  const { data, error } = await authClient.auth.getUser(accessToken);
  if (error && isTransientAuthRateLimit(error)) {
    return { ok: false, error: RATE_LIMITED, retryable: purpose === "status" };
  }
  const userId = data.user?.id;
  if (error || !userId) {
    return { ok: false, error: signedOut };
  }

  return {
    ok: true,
    userId,
    accessToken,
    userClient: createBackendUserClient(accessToken),
  };
}
