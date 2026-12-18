import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("ai", () => ({
  generateObject: vi.fn(),
}));

vi.mock("@ai-sdk/google", () => ({
  google: vi.fn(() => ({})),
}));

import { generateObject } from "ai";

import {
  WEBSITE_ANALYSIS_SYSTEM_PROMPT,
  analyzeCustomerDescription,
  analyzeFetchedWebsite,
  websiteAnalysisSchema,
} from "@/lib/ai/analyze-website";

const mockedGenerateObject = vi.mocked(generateObject);

function modelCall() {
  return mockedGenerateObject.mock.calls[0][0] as {
    system?: string;
    schema?: unknown;
    prompt?: string;
  };
}

const usable = {
  title: "Fireflies • Travel Enlightened",
  metaDescription: "Book accommodation, flights, transfers, and local activities.",
  headings: ["Why travel with us?"],
  bodyText: "Attractive travel offers and customer service in multiple languages for travellers.",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedGenerateObject.mockResolvedValue({
    object: {
      description: "A travel company.",
      keywords: ["travel"],
      hiddenKeywordVariations: ["trips"],
      intentPhrases: ["looking for a trip"],
      painPhrases: ["flights are expensive"],
      competitors: ["Expedia"],
      hiddenSubreddits: ["travel"],
    },
  } as never);
});

describe("website analysis generation", () => {
  it("keeps the existing system prompt, schema, and field set", async () => {
    await analyzeFetchedWebsite({
      submittedUrl: "https://fireflies.com/",
      finalUrl: "https://fireflies.com/en",
      chain: [{ url: "https://fireflies.com/", status: 200, location: null }],
      content: usable,
    });

    expect(mockedGenerateObject).toHaveBeenCalledTimes(1);
    const call = modelCall();
    expect(call.system).toBe(WEBSITE_ANALYSIS_SYSTEM_PROMPT);
    expect(call.schema).toBe(websiteAnalysisSchema);
    expect(Object.keys(websiteAnalysisSchema.shape).sort()).toEqual(
      ["competitors", "description", "hiddenKeywordVariations", "hiddenSubreddits", "intentPhrases", "keywords", "painPhrases"].sort(),
    );
    expect(call.prompt).toContain("Submitted URL: https://fireflies.com/");
    expect(call.prompt).toContain("Final URL: https://fireflies.com/en");
    expect(call.prompt).toContain("Website URL: https://fireflies.com/");
    expect(call.prompt).not.toContain("fireflies.ai");
  });

  it("does not call Gemini for title-only content", async () => {
    await expect(
      analyzeFetchedWebsite({
        submittedUrl: "https://fireflies.com/",
        finalUrl: "https://fireflies.com/",
        chain: [],
        content: { title: "Fireflies", metaDescription: "", headings: [], bodyText: "" },
      }),
    ).rejects.toThrow(/not usable/);
    expect(mockedGenerateObject).not.toHaveBeenCalled();
  });

  it("labels a customer description as the source and keeps the submitted URL", async () => {
    await analyzeCustomerDescription("https://fireflies.com/", "We book flights and hotels for travellers.");
    const call = modelCall();
    expect(call.system).toBe(WEBSITE_ANALYSIS_SYSTEM_PROMPT);
    expect(call.schema).toBe(websiteAnalysisSchema);
    expect(call.prompt).toContain("No website page was fetched.");
    expect(call.prompt).toContain("Website URL: https://fireflies.com/");
    expect(call.prompt).toContain("We book flights and hotels");
  });
});
