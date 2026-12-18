import "server-only";

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const DNS_TIMEOUT_MS = 2_000;

const blockList = new BlockList();
blockList.addSubnet("0.0.0.0", 8, "ipv4");
blockList.addSubnet("10.0.0.0", 8, "ipv4");
blockList.addSubnet("100.64.0.0", 10, "ipv4");
blockList.addSubnet("127.0.0.0", 8, "ipv4");
blockList.addSubnet("169.254.0.0", 16, "ipv4");
blockList.addSubnet("172.16.0.0", 12, "ipv4");
blockList.addSubnet("192.0.0.0", 24, "ipv4");
blockList.addSubnet("192.0.2.0", 24, "ipv4");
blockList.addSubnet("192.168.0.0", 16, "ipv4");
blockList.addSubnet("198.18.0.0", 15, "ipv4");
blockList.addSubnet("198.51.100.0", 24, "ipv4");
blockList.addSubnet("203.0.113.0", 24, "ipv4");
blockList.addSubnet("224.0.0.0", 4, "ipv4");
blockList.addSubnet("240.0.0.0", 4, "ipv4");
blockList.addAddress("::", "ipv6");
blockList.addAddress("::1", "ipv6");
blockList.addSubnet("fc00::", 7, "ipv6");
blockList.addSubnet("fe80::", 10, "ipv6");
blockList.addSubnet("ff00::", 8, "ipv6");
blockList.addSubnet("2001:db8::", 32, "ipv6");
blockList.addSubnet("2002::", 16, "ipv6");
blockList.addSubnet("64:ff9b::", 96, "ipv6");
blockList.addSubnet("64:ff9b:1::", 48, "ipv6");

const METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
]);

export class UnsafeAddressError extends Error {
  constructor(message = "That website address can't be used.") {
    super(message);
    this.name = "UnsafeAddressError";
  }
}

export class DnsNotFoundError extends Error {
  constructor() {
    super("We couldn't find that domain.");
    this.name = "DnsNotFoundError";
  }
}

export class DnsTimeoutError extends Error {
  constructor() {
    super("We couldn't confirm that domain just now.");
    this.name = "DnsTimeoutError";
  }
}

export type ResolvedAddress = {
  address: string;
  family: 4 | 6;
};

export type AddressLookup = (hostname: string) => Promise<ResolvedAddress[]>;

export function assertPublicHttpUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeAddressError();
  }
  if (url.username || url.password) {
    throw new UnsafeAddressError();
  }

  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (port !== 80 && port !== 443) {
    throw new UnsafeAddressError();
  }

  const hostname = url.hostname.replace(/\.$/, "").toLowerCase();
  if (!hostname || METADATA_HOSTS.has(hostname) || isObfuscatedIp(hostname)) {
    throw new UnsafeAddressError();
  }
  if (isIP(hostname) && !isPublicAddress(hostname)) {
    throw new UnsafeAddressError();
  }
}

export function isPublicAddress(address: string): boolean {
  const canonical = canonicalAddress(address);
  if (!canonical) return false;
  return !blockList.check(canonical.address, canonical.family);
}

export async function resolvePublicAddresses(
  hostname: string,
  options?: { lookup?: AddressLookup; timeoutMs?: number },
): Promise<ResolvedAddress[]> {
  const normalized = hostname.replace(/\.$/, "").toLowerCase();
  if (!normalized || METADATA_HOSTS.has(normalized) || isObfuscatedIp(normalized)) {
    throw new UnsafeAddressError();
  }

  if (isIP(normalized)) {
    if (!isPublicAddress(normalized)) throw new UnsafeAddressError();
    return [{ address: normalized, family: isIP(normalized) === 6 ? 6 : 4 }];
  }

  const lookupHost = options?.lookup ?? defaultLookup;
  const timeoutMs = options?.timeoutMs ?? DNS_TIMEOUT_MS;
  let records: ResolvedAddress[];
  try {
    records = await withTimeout(lookupHost(normalized), timeoutMs);
  } catch (error) {
    if (error instanceof DnsTimeoutError || error instanceof UnsafeAddressError || error instanceof DnsNotFoundError) {
      throw error;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND" || code === "ENODATA") throw new DnsNotFoundError();
    throw new DnsTimeoutError();
  }

  if (records.length === 0) throw new DnsNotFoundError();
  if (records.some((record) => !isPublicAddress(record.address))) {
    throw new UnsafeAddressError();
  }

  return records.map((record) => {
    const canonical = canonicalAddress(record.address);
    return {
      address: canonical?.address ?? record.address,
      family: canonical?.family === "ipv6" ? 6 : 4,
    };
  });
}

/**
 * DNS lookup used by Node's HTTP client. Every connection re-resolves and
 * receives only addresses that passed the public-address check, so a later
 * answer that includes a private address cannot be dialed.
 */
export function createPinnedLookup(lookup: AddressLookup = (hostname) => resolvePublicAddresses(hostname)) {
  return (
    hostname: string,
    options: { all?: boolean },
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void,
  ) => {
    lookup(hostname)
      .then((addresses) => {
        if (addresses.length === 0) {
          callback(Object.assign(new Error("DNS lookup failed"), { code: "ENOTFOUND" }), "");
          return;
        }
        if (options.all) {
          callback(
            null,
            addresses.map((entry) => ({ address: entry.address, family: entry.family })),
          );
          return;
        }
        callback(null, addresses[0].address, addresses[0].family);
      })
      .catch((error: unknown) => {
        const wrapped = (error instanceof Error ? error : new Error("DNS lookup failed")) as NodeJS.ErrnoException;
        if (!wrapped.code) wrapped.code = "EAI_FAIL";
        callback(wrapped, "");
      });
  };
}

async function defaultLookup(hostname: string): Promise<ResolvedAddress[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => ({
    address: record.address,
    family: record.family === 6 ? 6 : 4,
  }));
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new DnsTimeoutError()), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function canonicalAddress(address: string): { address: string; family: "ipv4" | "ipv6" } | null {
  if (isIP(address) === 4) return { address, family: "ipv4" };
  if (isIP(address) !== 6) return null;

  const mapped = mappedIpv4(address);
  if (mapped) return { address: mapped, family: "ipv4" };
  return { address, family: "ipv6" };
}

function mappedIpv4(address: string): string | null {
  const dotted = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (dotted && isIP(dotted[1]) === 4) return dotted[1];

  const hex = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!hex) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`;
}

function isObfuscatedIp(hostname: string): boolean {
  if (/^\d+$/.test(hostname)) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  const labels = hostname.split(".");
  if (labels.length >= 2 && labels.every((label) => /^\d+$/.test(label))) {
    return labels.some((label) => label.length > 1 && label.startsWith("0"));
  }
  return false;
}
