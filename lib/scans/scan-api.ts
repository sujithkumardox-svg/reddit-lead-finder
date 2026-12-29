/**
 * Shared HTTP status mapping for customer-facing scan API routes.
 * Authentication and ownership stay inside the existing server actions.
 */
export function scanApiErrorStatus(error: string): number {
  if (error.includes("signed in")) {
    return 401;
  }
  if (error.includes("rate limited")) {
    return 429;
  }
  if (error === "Project not found.") {
    return 404;
  }
  return 400;
}
