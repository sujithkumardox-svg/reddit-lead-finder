import "server-only";

import {
  DnsNotFoundError,
  DnsTimeoutError,
  UnsafeAddressError,
  assertPublicHttpUrl,
  resolvePublicAddresses,
} from "@/lib/ai/website-guard";

export type DomainCheck =
  | { status: "resolved" }
  | { status: "not_found" }
  | { status: "timeout" }
  | { status: "unsafe" };

/**
 * DNS-only validation for the onboarding form. It does not send HTTP and
 * does not download page content. A resolver timeout is reported separately
 * from a missing or malformed name.
 */
export async function checkWebsiteDomain(websiteUrl: string): Promise<DomainCheck> {
  let url: URL;
  try {
    url = new URL(websiteUrl);
    assertPublicHttpUrl(url);
  } catch (error) {
    if (error instanceof UnsafeAddressError) return { status: "unsafe" };
    return { status: "unsafe" };
  }

  try {
    await resolvePublicAddresses(url.hostname);
    return { status: "resolved" };
  } catch (error) {
    if (error instanceof DnsNotFoundError) return { status: "not_found" };
    if (error instanceof UnsafeAddressError) return { status: "unsafe" };
    if (error instanceof DnsTimeoutError) return { status: "timeout" };
    return { status: "timeout" };
  }
}
