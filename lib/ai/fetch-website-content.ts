import "server-only";

import http from "node:http";
import type { IncomingMessage } from "node:http";
import https from "node:https";

import * as cheerio from "cheerio";

import { isSameRegistrableDomain } from "@/lib/ai/registrable-domain";
import {
  UnsafeAddressError,
  assertPublicHttpUrl,
  createPinnedLookup,
} from "@/lib/ai/website-guard";

const DOCUMENT_TIMEOUT_MS = 12_000;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_TEXT_LENGTH = 8_000;
const MIN_META_LENGTH = 20;
const MIN_BODY_LENGTH = 80;

export const DOCUMENT_METHOD = "GET" as const;

const USER_AGENT = "Mozilla/5.0 (compatible; RedditLeadFinderBot/1.0)";

const RETRYABLE_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EPIPE",
  "EAI_AGAIN",
  "ECONNABORTED",
  "ABORT_ERR",
]);

export type WebsiteContent = {
  title: string;
  metaDescription: string;
  headings: string[];
  bodyText: string;
};

export type RedirectHop = {
  url: string;
  status: number;
  location: string | null;
};

export type WebsiteFetchResult =
  | {
      outcome: "usable";
      submittedUrl: string;
      finalUrl: string;
      chain: RedirectHop[];
      content: WebsiteContent;
    }
  | {
      outcome: "needs_render";
      submittedUrl: string;
      finalUrl: string;
      chain: RedirectHop[];
    }
  | {
      outcome: "unusable";
      submittedUrl: string;
      finalUrl: string;
      chain: RedirectHop[];
      reason: "challenge" | "empty" | "title_only" | "http_status" | "transport" | "oversize";
    }
  | {
      outcome: "confirmation_required";
      submittedUrl: string;
      nextUrl: string;
      chain: RedirectHop[];
    }
  | {
      outcome: "rejected";
      submittedUrl: string;
      chain: RedirectHop[];
      reason: "unsafe_redirect" | "too_many_redirects" | "bad_location";
    };

export type DocumentRequest = (input: {
  url: string;
  method: typeof DOCUMENT_METHOD;
  signal: AbortSignal;
}) => Promise<{ status: number; location: string | null; body: string }>;

export class DocumentTransportError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "DocumentTransportError";
    this.code = code;
  }
}

type FetchOptions = {
  request?: DocumentRequest;
  confirmedUrl?: string;
  render?: (url: string) => Promise<{ ok: true; html: string } | { ok: false }>;
};

/**
 * Guarded GET of one public page. Redirects are manual. A different
 * registrable domain is returned for confirmation and is not requested.
 * Transport failures are retried once. HTTP 403 and challenge pages are not.
 */
export async function fetchWebsiteContent(
  submittedUrl: string,
  options: FetchOptions = {},
): Promise<WebsiteFetchResult> {
  const request = options.request ?? requestWebsiteDocument;
  let current = submittedUrl;
  let confirmation = options.confirmedUrl ?? null;
  const chain: RedirectHop[] = [];
  let redirects = 0;

  try {
    assertPublicHttpUrl(new URL(current));
  } catch {
    return { outcome: "rejected", submittedUrl, chain, reason: "unsafe_redirect" };
  }

  while (true) {
    let response: { status: number; location: string | null; body: string };
    try {
      response = await requestWithRetry(request, current);
    } catch (error) {
      if (error instanceof UnsafeAddressError) {
        return { outcome: "rejected", submittedUrl, chain, reason: "unsafe_redirect" };
      }
      if (error instanceof DocumentTransportError && error.code === "oversize") {
        return { outcome: "unusable", submittedUrl, finalUrl: current, chain, reason: "oversize" };
      }
      return {
        outcome: "unusable",
        submittedUrl,
        finalUrl: current,
        chain,
        reason: "transport",
      };
    }

    if (isRedirect(response.status)) {
      const next = resolveLocation(current, response.location);
      chain.push({ url: current, status: response.status, location: next?.toString() ?? response.location });
      redirects += 1;
      if (!next) {
        return { outcome: "rejected", submittedUrl, chain, reason: "bad_location" };
      }
      if (redirects > MAX_REDIRECTS) {
        return { outcome: "rejected", submittedUrl, chain, reason: "too_many_redirects" };
      }
      try {
        assertPublicHttpUrl(next);
      } catch {
        return { outcome: "rejected", submittedUrl, chain, reason: "unsafe_redirect" };
      }
      if (!isSameRegistrableDomain(new URL(current).hostname, next.hostname)) {
        if (confirmation && sameDocument(confirmation, next.toString())) {
          confirmation = null;
          current = next.toString();
          continue;
        }
        return {
          outcome: "confirmation_required",
          submittedUrl,
          nextUrl: next.toString(),
          chain,
        };
      }
      current = next.toString();
      continue;
    }

    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return {
        outcome: "unusable",
        submittedUrl,
        finalUrl: current,
        chain,
        reason: isChallengeHtml(response.body) ? "challenge" : "http_status",
      };
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        outcome: "unusable",
        submittedUrl,
        finalUrl: current,
        chain,
        reason: "http_status",
      };
    }

    const decision = classifyHtml(response.body);
    if (decision.kind === "usable") {
      return { outcome: "usable", submittedUrl, finalUrl: current, chain, content: decision.content };
    }
    if (decision.kind === "needs_render") {
      return { outcome: "needs_render", submittedUrl, finalUrl: current, chain };
    }
    return {
      outcome: "unusable",
      submittedUrl,
      finalUrl: current,
      chain,
      reason: decision.reason,
    };
  }
}

/**
 * Static extraction, then one render when the HTML is an empty app shell.
 * Cross-domain confirmation and unsafe redirects are returned unchanged.
 */
export async function resolveWebsiteExtraction(
  submittedUrl: string,
  options: FetchOptions = {},
): Promise<
  | Extract<WebsiteFetchResult, { outcome: "usable" | "confirmation_required" | "rejected" }>
  | { outcome: "needs_description"; submittedUrl: string; finalUrl: string; chain: RedirectHop[] }
> {
  const fetched = await fetchWebsiteContent(submittedUrl, options);
  if (
    fetched.outcome === "usable" ||
    fetched.outcome === "confirmation_required" ||
    fetched.outcome === "rejected"
  ) {
    return fetched;
  }

  if (fetched.outcome === "needs_render" && options.render) {
    const rendered = await options.render(fetched.finalUrl);
    if (rendered.ok) {
      const decision = classifyHtml(rendered.html);
      if (decision.kind === "usable") {
        return {
          outcome: "usable",
          submittedUrl,
          finalUrl: fetched.finalUrl,
          chain: fetched.chain,
          content: decision.content,
        };
      }
    }
  }

  const finalUrl = fetched.outcome === "unusable" || fetched.outcome === "needs_render" ? fetched.finalUrl : submittedUrl;
  const chain = fetched.chain;
  return { outcome: "needs_description", submittedUrl, finalUrl, chain };
}

export function classifyHtml(
  html: string,
):
  | { kind: "usable"; content: WebsiteContent }
  | { kind: "needs_render"; content: WebsiteContent }
  | { kind: "unusable"; reason: "challenge" | "empty" | "title_only"; content: WebsiteContent } {
  const content = extractPageText(html);
  if (isChallengeHtml(html) || isChallengeTitle(content.title)) {
    return { kind: "unusable", reason: "challenge", content };
  }
  if (isUsablePageContent(content)) {
    return { kind: "usable", content };
  }
  if (isJavaScriptShell(html)) {
    return { kind: "needs_render", content };
  }
  if (!content.title && !content.metaDescription && !content.bodyText) {
    return { kind: "unusable", reason: "empty", content };
  }
  return { kind: "unusable", reason: "title_only", content };
}

export function isUsablePageContent(content: WebsiteContent): boolean {
  return content.metaDescription.trim().length >= MIN_META_LENGTH || content.bodyText.trim().length >= MIN_BODY_LENGTH;
}

export function extractPageText(html: string): WebsiteContent {
  const $ = cheerio.load(html);
  const title = $("title").first().text().replace(/\s+/g, " ").trim();
  const metaDescription =
    $('meta[name="description"]').attr("content")?.replace(/\s+/g, " ").trim() ??
    $('meta[property="og:description"]').attr("content")?.replace(/\s+/g, " ").trim() ??
    "";
  const headings = $("h1, h2")
    .map((_, element) => $(element).text().replace(/\s+/g, " ").trim())
    .get()
    .filter(Boolean)
    .slice(0, 20);

  $("script, style, noscript, svg, iframe").remove();
  $("[id], [class]").each((_, element) => {
    const id = $(element).attr("id") ?? "";
    const className = $(element).attr("class") ?? "";
    if (/cookie|consent|cookiebot|onetrust/i.test(`${id} ${className}`)) {
      $(element).remove();
    }
  });
  $("nav").remove();

  const bodyText = $("body").text().replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_LENGTH);
  return { title, metaDescription, headings, bodyText };
}

export async function requestWebsiteDocument(input: {
  url: string;
  method: typeof DOCUMENT_METHOD;
  signal: AbortSignal;
}): Promise<{ status: number; location: string | null; body: string }> {
  const url = new URL(input.url);
  assertPublicHttpUrl(url);
  const transport = url.protocol === "https:" ? https : http;
  const lookup = createPinnedLookup();

  return new Promise((resolve, reject) => {
    const request = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: DOCUMENT_METHOD,
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "Accept-Encoding": "identity",
          Host: url.host,
          "User-Agent": USER_AGENT,
        },
        lookup: lookup as unknown as https.RequestOptions["lookup"],
        servername: url.hostname,
        timeout: DOCUMENT_TIMEOUT_MS,
      },
      (response) => {
        const locationHeader = response.headers.location;
        const location = Array.isArray(locationHeader) ? locationHeader[0] ?? null : locationHeader ?? null;
        if (isRedirect(response.statusCode ?? 0)) {
          response.destroy();
          resolve({ status: response.statusCode ?? 0, location, body: "" });
          return;
        }
        void readLimited(response)
          .then((body) => {
            if (body.oversize) {
              reject(new DocumentTransportError("oversize"));
              return;
            }
            resolve({ status: response.statusCode ?? 0, location, body: body.text });
          })
          .catch((error: unknown) => reject(error));
      },
    );

    const fail = (error: unknown) => {
      request.destroy();
      const code = errorCode(error);
      reject(new DocumentTransportError(code));
    };

    input.signal.addEventListener("abort", () => fail(Object.assign(new Error("aborted"), { code: "ABORT_ERR" })), {
      once: true,
    });
    request.setTimeout(DOCUMENT_TIMEOUT_MS, () => fail(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    request.on("error", fail);
    request.end();
  });
}

async function requestWithRetry(
  request: DocumentRequest,
  url: string,
): Promise<{ status: number; location: string | null; body: string }> {
  try {
    return await requestOnce(request, url);
  } catch (error) {
    if (!isRetryable(error)) throw error;
    return requestOnce(request, url);
  }
}

function requestOnce(request: DocumentRequest, url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOCUMENT_TIMEOUT_MS);
  return request({ url, method: DOCUMENT_METHOD, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function isRetryable(error: unknown): boolean {
  if (error instanceof UnsafeAddressError) return false;
  if (error instanceof DocumentTransportError && error.code === "oversize") return false;
  if (error instanceof DocumentTransportError && RETRYABLE_CODES.has(error.code)) return true;
  const code = errorCode(error);
  return RETRYABLE_CODES.has(code) || (error instanceof Error && error.name === "AbortError");
}

function readLimited(response: IncomingMessage): Promise<{ text: string; oversize: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    response.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += buffer.length;
      if (received > MAX_DOCUMENT_BYTES) {
        response.destroy();
        resolve({ text: "", oversize: true });
        return;
      }
      chunks.push(buffer);
    });
    response.on("end", () => resolve({ text: Buffer.concat(chunks).toString("utf8"), oversize: false }));
    response.on("error", reject);
  });
}

function resolveLocation(current: string, location: string | null): URL | null {
  if (!location) return null;
  try {
    return new URL(location, current);
  } catch {
    return null;
  }
}

function sameDocument(left: string, right: string): boolean {
  const a = new URL(left);
  const b = new URL(right);
  return a.href === b.href;
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isChallengeTitle(title: string): boolean {
  const value = title.toLowerCase();
  return value.includes("just a moment") || value.includes("attention required") || value === "access denied";
}

function isChallengeHtml(html: string): boolean {
  const sample = html.slice(0, 4_000).toLowerCase();
  return (
    sample.includes("cf-browser-verification") ||
    sample.includes("cf-challenge") ||
    sample.includes("checking your browser") ||
    sample.includes("just a moment")
  );
}

function isJavaScriptShell(html: string): boolean {
  return /id=["']__nuxt["']|id=["']__next["']|id=["']root["']|data-ssr=["']false["']/i.test(html);
}

function errorCode(error: unknown): string {
  if (error instanceof DocumentTransportError) return error.code;
  if (typeof error === "object" && error && "code" in error && typeof error.code === "string") return error.code;
  if (error instanceof Error && error.name === "AbortError") return "ABORT_ERR";
  return "ECONNRESET";
}
