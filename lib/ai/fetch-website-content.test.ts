import { describe, expect, it, vi } from "vitest";

import {
  DOCUMENT_METHOD,
  DocumentTransportError,
  classifyHtml,
  fetchWebsiteContent,
  resolveWebsiteExtraction,
} from "@/lib/ai/fetch-website-content";

const MENTOR = `<!doctype html><html><head><title>MentorCruise</title><meta name="description" content="Find a mentor and grow your career with expert guidance."></head><body><h1>Mentorship</h1><p>${"Book a mentor ".repeat(12)}</p></body></html>`;
const LEADVERSE = `<!doctype html><html><head><title>Leadverse</title><meta name="description" content="Find buyers on Reddit and message them on autopilot."></head><body><h1>Find buyers</h1><p>${"Reddit buyers ".repeat(12)}</p></body></html>`;
const SEVENS = `<!doctype html><html><head><title>7Devs</title><meta name="description" content="7Devs builds software products for growing companies."></head><body><h1>Software</h1><p>${"Product studio ".repeat(12)}</p></body></html>`;
const FRAMER = `<!doctype html><html><head><title>Framer</title><meta name="description" content="Framer is the design and publishing platform for websites."></head><body><h1>Design</h1><p>${"Publish a site ".repeat(12)}</p></body></html>`;
const SHELL = `<!doctype html><html><head><title>Fireflies</title></head><body><div id="__nuxt"></div></body></html>`;
const TRAVEL = `<!doctype html><html><head><title>Fireflies • Travel Enlightened</title><meta name="description" content="Using the official website of Fireflies, you can book your accommodation, flight, transfer and tickets."></head><body><h1>Why travel with us?</h1><p>Attractive travel offers and customer service in multiple languages.</p></body></html>`;
const MEETINGS = `<!doctype html><html><head><title>Fireflies.ai | AI Teammate for Meetings</title><meta name="description" content="Fireflies.ai is an AI teammate for meetings, email, and Slack."></head><body><h1>Meetings</h1><p>${"Meeting notes ".repeat(12)}</p></body></html>`;
const CHALLENGE = `<!doctype html><html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>`;
const EMPTY = `<!doctype html><html><head></head><body></body></html>`;
const TITLE_ONLY = `<!doctype html><html><head><title>Acme Widgets</title></head><body><p>Hi</p></body></html>`;

describe("guarded website extraction", () => {
  it("reads MentorCruise with GET when the document is HTTP 200", async () => {
    const calls: string[] = [];
    const result = await fetchWebsiteContent("https://mentorcruise.com/", {
      request: ({ url, method }) => {
        calls.push(`${method} ${url}`);
        return Promise.resolve({ status: 200, location: null, body: MENTOR });
      },
    });

    expect(DOCUMENT_METHOD).toBe("GET");
    expect(calls).toEqual(["GET https://mentorcruise.com/"]);
    expect(result.outcome).toBe("usable");
    if (result.outcome === "usable") expect(result.content.title).toBe("MentorCruise");
  });

  it("extracts Leadverse static HTML without rendering", async () => {
    const render = vi.fn();
    const result = await resolveWebsiteExtraction("https://leadverse.ai/", {
      render,
      request: () => Promise.resolve({ status: 200, location: null, body: LEADVERSE }),
    });

    expect(render).not.toHaveBeenCalled();
    expect(result.outcome).toBe("usable");
    if (result.outcome === "usable") expect(result.content.metaDescription).toMatch(/Reddit/);
  });

  it("stops a Framer cross-domain redirect before the destination is fetched", async () => {
    const calls: string[] = [];
    const result = await fetchWebsiteContent("https://framer.net/", {
      request: ({ url }) => {
        calls.push(url);
        return Promise.resolve({ status: 301, location: "https://www.framer.com/", body: "" });
      },
    });

    expect(calls).toEqual(["https://framer.net/"]);
    expect(result.outcome).toBe("confirmation_required");
    if (result.outcome === "confirmation_required") expect(result.nextUrl).toBe("https://www.framer.com/");
  });

  it("fetches the Framer destination only after that exact hop is confirmed", async () => {
    const calls: string[] = [];
    const result = await fetchWebsiteContent("https://framer.net/", {
      confirmedUrl: "https://www.framer.com/",
      request: ({ url }) => {
        calls.push(url);
        if (url.startsWith("https://framer.net")) {
          return Promise.resolve({ status: 301, location: "https://www.framer.com/", body: "" });
        }
        return Promise.resolve({ status: 200, location: null, body: FRAMER });
      },
    });

    expect(calls).toEqual(["https://framer.net/", "https://www.framer.com/"]);
    expect(result.outcome).toBe("usable");
    if (result.outcome === "usable") {
      expect(result.submittedUrl).toBe("https://framer.net/");
      expect(result.finalUrl).toBe("https://www.framer.com/");
    }
  });

  it("follows the same-site www redirect for 7devs.in", async () => {
    const calls: string[] = [];
    const result = await fetchWebsiteContent("https://7devs.in/", {
      request: ({ url }) => {
        calls.push(url);
        if (url === "https://7devs.in/") {
          return Promise.resolve({ status: 301, location: "https://www.7devs.in/", body: "" });
        }
        return Promise.resolve({ status: 200, location: null, body: SEVENS });
      },
    });

    expect(calls).toEqual(["https://7devs.in/", "https://www.7devs.in/"]);
    expect(result.outcome).toBe("usable");
  });

  it("renders the Fireflies.com shell and keeps that host", async () => {
    const requested: string[] = [];
    const render = vi.fn(async (url: string) => {
      expect(url.startsWith("https://fireflies.com")).toBe(true);
      return { ok: true as const, html: TRAVEL };
    });
    const result = await resolveWebsiteExtraction("https://fireflies.com/", {
      render,
      request: ({ url }) => {
        requested.push(url);
        return Promise.resolve({ status: 200, location: null, body: SHELL });
      },
    });

    expect(requested).toEqual(["https://fireflies.com/"]);
    expect(render).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("usable");
    if (result.outcome === "usable") {
      expect(result.submittedUrl).toBe("https://fireflies.com/");
      expect(result.content.title).toMatch(/Travel/);
      expect(result.content.bodyText.toLowerCase()).not.toMatch(/meeting/);
    }
  });

  it("keeps fireflies.ai as its own site and does not render it", async () => {
    const render = vi.fn();
    const result = await resolveWebsiteExtraction("https://fireflies.ai/", {
      render,
      request: () => Promise.resolve({ status: 200, location: null, body: MEETINGS }),
    });

    expect(render).not.toHaveBeenCalled();
    expect(result.outcome).toBe("usable");
    if (result.outcome === "usable") {
      expect(result.finalUrl).toBe("https://fireflies.ai/");
      expect(result.content.title).toMatch(/Meetings/);
    }
  });

  it("sends challenge, empty, and title-only pages to the description path", async () => {
    const render = vi.fn(async () => ({ ok: false as const }));
    for (const body of [CHALLENGE, EMPTY, TITLE_ONLY]) {
      const result = await resolveWebsiteExtraction("https://customer.example/", {
        render,
        request: () => Promise.resolve({ status: 200, location: null, body }),
      });
      expect(result.outcome).toBe("needs_description");
    }
    expect(render).not.toHaveBeenCalled();
    expect(classifyHtml(CHALLENGE).kind).toBe("unusable");
    expect(classifyHtml(SHELL).kind).toBe("needs_render");
  });

  it("does not fetch an unsafe redirect destination", async () => {
    const calls: string[] = [];
    const result = await fetchWebsiteContent("https://customer.example/", {
      request: ({ url }) => {
        calls.push(url);
        return Promise.resolve({ status: 302, location: "http://127.0.0.1/secret", body: "" });
      },
    });

    expect(calls).toEqual(["https://customer.example/"]);
    expect(result.outcome).toBe("rejected");
  });

  it("retries one transport failure and does not retry HTTP 403", async () => {
    let attempts = 0;
    const recovered = await fetchWebsiteContent("https://customer.example/", {
      request: () => {
        attempts += 1;
        if (attempts === 1) return Promise.reject(new DocumentTransportError("ECONNRESET"));
        return Promise.resolve({ status: 200, location: null, body: LEADVERSE });
      },
    });
    expect(attempts).toBe(2);
    expect(recovered.outcome).toBe("usable");

    let forbiddenAttempts = 0;
    const forbidden = await fetchWebsiteContent("https://customer.example/", {
      request: () => {
        forbiddenAttempts += 1;
        return Promise.resolve({ status: 403, location: null, body: CHALLENGE });
      },
    });
    expect(forbiddenAttempts).toBe(1);
    expect(forbidden.outcome).toBe("unusable");

    let failed = 0;
    const dropped = await fetchWebsiteContent("https://customer.example/", {
      request: () => {
        failed += 1;
        return Promise.reject(new DocumentTransportError("ETIMEDOUT"));
      },
    });
    expect(failed).toBe(2);
    expect(dropped.outcome).toBe("unusable");
  });
});
