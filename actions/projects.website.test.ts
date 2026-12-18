import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("@/services/projects", () => ({
  createProject: vi.fn(),
  updateProject: vi.fn(),
}));

vi.mock("@/lib/ai/check-website-reachable", () => ({
  checkWebsiteDomain: vi.fn(),
}));

vi.mock("@/lib/ai/fetch-website-content", () => ({
  resolveWebsiteExtraction: vi.fn(),
}));

vi.mock("@/lib/ai/render-website-content", () => ({
  renderWebsiteContent: vi.fn(),
}));

vi.mock("@/lib/ai/analyze-website", () => ({
  analyzeFetchedWebsite: vi.fn(),
  analyzeCustomerDescription: vi.fn(),
}));

import {
  analyzeDescriptionAction,
  analyzeWebsiteAction,
  validateWebsiteAction,
} from "@/actions/projects";
import { analyzeCustomerDescription, analyzeFetchedWebsite } from "@/lib/ai/analyze-website";
import { checkWebsiteDomain } from "@/lib/ai/check-website-reachable";
import { resolveWebsiteExtraction } from "@/lib/ai/fetch-website-content";
import { createClient } from "@/lib/supabase/server";

const mockedCreateClient = vi.mocked(createClient);
const mockedCheckDomain = vi.mocked(checkWebsiteDomain);
const mockedResolve = vi.mocked(resolveWebsiteExtraction);
const mockedAnalyze = vi.mocked(analyzeFetchedWebsite);
const mockedDescribe = vi.mocked(analyzeCustomerDescription);

const analysis = {
  description: "A travel company.",
  keywords: ["travel"],
  hiddenKeywords: ["trips"],
  intentPhrases: ["looking for a trip"],
  painPhrases: ["flights are expensive"],
  competitors: ["Expedia"],
  hiddenSubreddits: ["travel"],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedCreateClient.mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
  } as never);
});

describe("onboarding website actions", () => {
  it("keeps a malformed URL distinct from a missing domain and a DNS timeout", async () => {
    const malformed = await validateWebsiteAction("not a url");
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.code).toBe("invalid_format");
    expect(mockedCheckDomain).not.toHaveBeenCalled();

    mockedCheckDomain.mockResolvedValueOnce({ status: "not_found" });
    const missing = await validateWebsiteAction("https://missing.example/");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("domain_not_found");

    mockedCheckDomain.mockResolvedValueOnce({ status: "timeout" });
    const timeout = await validateWebsiteAction("https://customer.example/");
    expect(timeout.ok).toBe(true);
    if (timeout.ok) expect(timeout.data.status).toBe("dns_timeout");
  });

  it("saves the submitted Fireflies URL even when the fetched page is a same-site path", async () => {
    mockedResolve.mockResolvedValue({
      outcome: "usable",
      submittedUrl: "https://fireflies.com/",
      finalUrl: "https://fireflies.com/en",
      chain: [],
      content: {
        title: "Fireflies • Travel Enlightened",
        metaDescription: "Book accommodation and flights.",
        headings: ["Why travel with us?"],
        bodyText: "Attractive travel offers for travellers across many countries.",
      },
    });
    mockedAnalyze.mockResolvedValue(analysis);

    const result = await analyzeWebsiteAction("https://fireflies.com");
    expect(result.ok).toBe(true);
    if (result.ok && result.data.kind === "draft") {
      expect(result.data.draft.websiteUrl).toBe("https://fireflies.com/");
      expect(result.data.source).toBe("website");
    }
    expect(mockedAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({ submittedUrl: "https://fireflies.com/", finalUrl: "https://fireflies.com/en" }),
    );
  });

  it("asks for confirmation instead of analyzing a cross-domain destination", async () => {
    mockedResolve.mockResolvedValue({
      outcome: "confirmation_required",
      submittedUrl: "https://framer.net/",
      nextUrl: "https://www.framer.com/",
      chain: [],
    });

    const result = await analyzeWebsiteAction("https://framer.net");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({
        kind: "confirm_redirect",
        submittedUrl: "https://framer.net/",
        nextUrl: "https://www.framer.com/",
      });
    }
    expect(mockedAnalyze).not.toHaveBeenCalled();
  });

  it("builds a description draft without claiming the website was fetched", async () => {
    mockedDescribe.mockResolvedValue(analysis);
    const result = await analyzeDescriptionAction("https://fireflies.com", "We book flights and hotels.");
    expect(result.ok).toBe(true);
    if (result.ok && result.data.kind === "draft") {
      expect(result.data.source).toBe("description");
      expect(result.data.draft.websiteUrl).toBe("https://fireflies.com/");
    }
    expect(mockedResolve).not.toHaveBeenCalled();
  });
});
