import "server-only";

import { startGuardedProxy, type GuardedProxy } from "@/lib/ai/guarded-browser-proxy";
import { UnsafeAddressError, assertPublicHttpUrl, resolvePublicAddresses } from "@/lib/ai/website-guard";

const RENDER_TIMEOUT_MS = 20_000;
const USER_AGENT = "Mozilla/5.0 (compatible; RedditLeadFinderBot/1.0)";

export type RenderResult = { ok: true; html: string } | { ok: false; reason: "busy" | "failed" };

let renderInProgress = false;

/**
 * One Chromium render of a public page, through the guarded proxy.
 * A second caller in this process does not start another browser.
 * Launch or navigation failure closes every resource and returns failed.
 */
export async function renderWebsiteContent(url: string): Promise<RenderResult> {
  if (renderInProgress) return { ok: false, reason: "busy" };

  let parsed: URL;
  try {
    parsed = new URL(url);
    assertPublicHttpUrl(parsed);
  } catch {
    return { ok: false, reason: "failed" };
  }

  renderInProgress = true;
  let proxy: GuardedProxy | undefined;
  let browser: Awaited<ReturnType<typeof import("playwright-core").chromium.launch>> | undefined;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void browser?.close().catch(() => {});
    void proxy?.close().catch(() => {});
  }, RENDER_TIMEOUT_MS);

  try {
    proxy = await startGuardedProxy();
    const { chromium } = await import("playwright-core");
    const chromiumBinary = await import("@sparticuz/chromium");
    const executablePath = await chromiumBinary.default.executablePath();
    browser = await chromium.launch({
      executablePath,
      args: [
        ...chromiumBinary.default.args,
        "--disable-quic",
        "--disable-webrtc",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--disable-features=AsyncDns,DnsOverHttps",
        "--disable-dev-shm-usage",
      ],
      proxy: { server: proxy.url, bypass: "<-loopback>" },
      timeout: RENDER_TIMEOUT_MS,
    });
    const context = await browser.newContext({
      userAgent: USER_AGENT,
      serviceWorkers: "block",
      ignoreHTTPSErrors: false,
    });
    const page = await context.newPage();
    await page.route("**/*", async (route) => {
      if (timedOut) {
        await route.abort();
        return;
      }
      if (!(await routeIsPublic(route.request().url()))) {
        await route.abort();
        return;
      }
      await route.continue();
    });
    await page.goto(parsed.toString(), { waitUntil: "domcontentloaded", timeout: RENDER_TIMEOUT_MS });
    await page
      .waitForFunction(() => (document.body?.innerText ?? "").trim().length > 80, undefined, {
        timeout: 8_000,
      })
      .catch(() => {});
    if (timedOut) return { ok: false, reason: "failed" };
    const html = await page.content();
    return { ok: true, html };
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    clearTimeout(timer);
    renderInProgress = false;
    await browser?.close().catch(() => {});
    await proxy?.close().catch(() => {});
  }
}

async function routeIsPublic(rawUrl: string): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  try {
    assertPublicHttpUrl(url);
    await resolvePublicAddresses(url.hostname);
    return true;
  } catch (error) {
    if (error instanceof UnsafeAddressError) return false;
    return false;
  }
}
