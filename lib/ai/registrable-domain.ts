import { getDomain } from "tldts";

function normalizeHostname(hostname: string): string {
  return hostname.replace(/\.$/, "").toLowerCase();
}

/**
 * Public-suffix registrable domain (example.co.uk), or null when the host
 * has none (an IP address, or a single label).
 */
export function registrableDomain(hostname: string): string | null {
  const domain = getDomain(normalizeHostname(hostname), {
    validateHostname: true,
    detectIp: true,
  });
  return domain ? domain.toLowerCase() : null;
}

export function isSameRegistrableDomain(leftHost: string, rightHost: string): boolean {
  const left = normalizeHostname(leftHost);
  const right = normalizeHostname(rightHost);
  if (left === right) return true;

  const leftDomain = registrableDomain(left);
  const rightDomain = registrableDomain(right);
  return Boolean(leftDomain && rightDomain && leftDomain === rightDomain);
}
