export type CorsDecision =
  | { ok: true; origin: string | null }
  | { ok: false; status: 403; error: string };

function parseAllowedOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "*" || trimmed.includes("*")) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function readConfiguredOriginValues(
  frontendOrigin: string | undefined = process.env.FRONTEND_ORIGIN,
  frontendOrigins: string | undefined = process.env.FRONTEND_ORIGINS,
): string[] {
  return [frontendOrigin, frontendOrigins]
    .flatMap((value) => (value ?? "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

export function readFrontendOrigin(
  value: string | undefined = process.env.FRONTEND_ORIGIN,
): string | null {
  return parseAllowedOrigin(value ?? "");
}

export function readAllowedFrontendOrigins(
  frontendOrigin: string | undefined = process.env.FRONTEND_ORIGIN,
  frontendOrigins: string | undefined = process.env.FRONTEND_ORIGINS,
): string[] | null {
  const configured = readConfiguredOriginValues(frontendOrigin, frontendOrigins);
  if (configured.length === 0) {
    return null;
  }

  const origins: string[] = [];
  for (const value of configured) {
    const origin = parseAllowedOrigin(value);
    if (!origin) {
      return null;
    }
    if (!origins.includes(origin)) {
      origins.push(origin);
    }
  }
  return origins;
}

export function decideCorsOrigin(
  requestOrigin: string | null | undefined,
  allowedOrigins: string[] | null = readAllowedFrontendOrigins(),
): CorsDecision {
  if (!allowedOrigins || allowedOrigins.length === 0) {
    return { ok: false, status: 403, error: "Frontend origin is not configured." };
  }
  if (!requestOrigin) {
    return { ok: true, origin: null };
  }
  if (allowedOrigins.includes(requestOrigin)) {
    return { ok: true, origin: requestOrigin };
  }
  return { ok: false, status: 403, error: "Origin is not allowed." };
}

export function corsHeaders(allowedOrigin: string | null): Record<string, string> {
  if (!allowedOrigin) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    Vary: "Origin",
  };
}

export function corsHeadersForRequestOrigin(
  requestOrigin: string | null | undefined,
): Record<string, string> {
  const cors = decideCorsOrigin(requestOrigin);
  return cors.ok ? corsHeaders(cors.origin) : {};
}
