import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("playwright-core", () => ({
  chromium: { launch: vi.fn() },
}));

vi.mock("@sparticuz/chromium", () => ({
  default: {
    args: [],
    executablePath: async () => "/tmp/chromium",
  },
}));

vi.mock("@/lib/ai/guarded-browser-proxy", () => ({
  startGuardedProxy: vi.fn(async () => ({
    url: "http://127.0.0.1:1",
    close: async () => {},
  })),
}));

import { chromium } from "playwright-core";

import { renderWebsiteContent } from "@/lib/ai/render-website-content";

const mockedLaunch = vi.mocked(chromium.launch);

beforeEach(() => {
  mockedLaunch.mockReset();
});

describe("website renderer", () => {
  it("does not launch a second browser while one render is in progress", async () => {
    let rejectLaunch: (error: Error) => void = () => {};
    mockedLaunch.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectLaunch = reject;
        }) as never,
    );

    const first = renderWebsiteContent("https://fireflies.com/");
    await vi.waitFor(() => expect(mockedLaunch).toHaveBeenCalledTimes(1));
    const second = await renderWebsiteContent("https://fireflies.com/");

    expect(second).toEqual({ ok: false, reason: "busy" });
    rejectLaunch(new Error("stop"));
    await expect(first).resolves.toEqual({ ok: false, reason: "failed" });
  });

  it("does not launch Chromium for an unsafe URL", async () => {
    const result = await renderWebsiteContent("http://127.0.0.1/");
    expect(result).toEqual({ ok: false, reason: "failed" });
    expect(mockedLaunch).not.toHaveBeenCalled();
  });
});
