import { describe, expect, it } from "vitest";

import { isSameRegistrableDomain, registrableDomain } from "@/lib/ai/registrable-domain";
import {
  DnsTimeoutError,
  UnsafeAddressError,
  createPinnedLookup,
  isPublicAddress,
  resolvePublicAddresses,
} from "@/lib/ai/website-guard";
import { checkWebsiteDomain } from "@/lib/ai/check-website-reachable";

describe("website address guard", () => {
  it("rejects loopback, private, link-local, CGNAT, multicast, and metadata addresses", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "224.0.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1"]) {
      expect(isPublicAddress(address)).toBe(false);
    }
    expect(isPublicAddress("::ffff:127.0.0.1")).toBe(false);
    expect(isPublicAddress("8.8.8.8")).toBe(true);
  });

  it("rejects a DNS answer that mixes a public address with a private one", async () => {
    await expect(
      resolvePublicAddresses("customer.example", {
        timeoutMs: 200,
        lookup: async () => [
          { address: "8.8.8.8", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ],
      }),
    ).rejects.toBeInstanceOf(UnsafeAddressError);
  });

  it("pins only the validated public address and does not return a private one", async () => {
    const lookup = createPinnedLookup(async () => [{ address: "8.8.8.8", family: 4 }]);
    const result = await new Promise<{ address: string | { address: string; family: number }[]; family?: number }>(
      (resolve) => {
        lookup("customer.example", {}, (error, address, family) => {
          expect(error).toBeNull();
          resolve({ address, family });
        });
      },
    );
    expect(result.address).toBe("8.8.8.8");
    expect(result.family).toBe(4);
  });

  it("does not hand a dialable address back when resolution is unsafe", async () => {
    const lookup = createPinnedLookup(async () => {
      throw new UnsafeAddressError();
    });
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      lookup("customer.example", {}, (lookupError) => resolve(lookupError));
    });
    expect(error).toBeInstanceOf(UnsafeAddressError);
  });

  it("reports a hanging resolver as a timeout rather than a missing domain", async () => {
    await expect(
      resolvePublicAddresses("customer.example", {
        timeoutMs: 20,
        lookup: () => new Promise(() => {}),
      }),
    ).rejects.toBeInstanceOf(DnsTimeoutError);
  });

  it("classifies a loopback URL and a non-web port as unsafe", async () => {
    await expect(checkWebsiteDomain("http://127.0.0.1/")).resolves.toEqual({ status: "unsafe" });
    await expect(checkWebsiteDomain("https://example.com:8080/")).resolves.toEqual({ status: "unsafe" });
    await expect(checkWebsiteDomain("http://169.254.169.254/latest")).resolves.toEqual({ status: "unsafe" });
  });

  it("treats www and the apex as the same site, and different suffixes as different sites", () => {
    expect(registrableDomain("www.7devs.in")).toBe("7devs.in");
    expect(isSameRegistrableDomain("7devs.in", "www.7devs.in")).toBe(true);
    expect(isSameRegistrableDomain("framer.net", "www.framer.com")).toBe(false);
    expect(isSameRegistrableDomain("fireflies.com", "fireflies.ai")).toBe(false);
    expect(isSameRegistrableDomain("fireflies.com", "www.fireflies.com")).toBe(true);
  });
});
