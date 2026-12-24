import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStart, mockGet, mockListItems, mockActor, mockRun, mockDataset } = vi.hoisted(() => ({
  mockStart: vi.fn(),
  mockGet: vi.fn(),
  mockListItems: vi.fn(),
  mockActor: vi.fn(),
  mockRun: vi.fn(),
  mockDataset: vi.fn(),
}));

vi.mock("apify-client", () => ({
  ApifyClient: class MockApifyClient {
    actor(id: string) {
      mockActor(id);
      return { start: mockStart };
    }
    run(id: string) {
      mockRun(id);
      return { get: mockGet };
    }
    dataset(id: string) {
      mockDataset(id);
      return { listItems: mockListItems };
    }
  },
}));

import {
  HarshMaurRedditScraper,
  buildHarshMaurDurableActorInput,
  buildHarshMaurDurableRunOptions,
} from "@/lib/reddit/providers/harsh-maur-reddit-scraper";

const originalToken = process.env.APIFY_TOKEN;

const request = {
  searchTerms: Array.from({ length: 25 }, (_, index) => `term-${index + 1}`),
  searchTime: "week" as const,
  searchSort: "relevance" as const,
  maxTotalChargeUsd: 0.4,
};

beforeEach(() => {
  mockStart.mockReset();
  mockGet.mockReset();
  mockListItems.mockReset();
  mockActor.mockReset();
  mockRun.mockReset();
  mockDataset.mockReset();
  process.env.APIFY_TOKEN = "test-token";
  mockStart.mockResolvedValue({
    id: "run-1",
    defaultDatasetId: "dataset-1",
    status: "READY",
  });
});

afterEach(() => {
  if (originalToken === undefined) {
    delete process.env.APIFY_TOKEN;
  } else {
    process.env.APIFY_TOKEN = originalToken;
  }
});

describe("durable Harsh Maur Actor input", () => {
  it("sends all 25 terms globally with week/relevance and omits maxPostsCount", () => {
    const input = buildHarshMaurDurableActorInput(request);

    expect(input.searchTerms).toHaveLength(25);
    expect(input).toEqual({
      searchTerms: request.searchTerms,
      searchPosts: true,
      searchComments: false,
      searchCommunities: false,
      crawlCommentsPerPost: false,
      searchTime: "week",
      searchSort: "relevance",
      includeNSFW: false,
      aiAnalysis: false,
    });
    expect(input).not.toHaveProperty("maxPostsCount");
    expect(input).not.toHaveProperty("withinCommunity");
    expect(input).not.toHaveProperty("postedAfter");
    expect(input).not.toHaveProperty("postedBefore");
  });

  it("passes build latest and maxTotalChargeUsd as run options", () => {
    expect(buildHarshMaurDurableRunOptions(request)).toEqual({
      build: "latest",
      maxTotalChargeUsd: 0.4,
      log: null,
    });
  });
});

describe("HarshMaurRedditScraper durable run methods", () => {
  it("starts one latest Actor run and returns the Run ID immediately", async () => {
    const provider = new HarshMaurRedditScraper();
    const run = await provider.startRun(request);

    expect(mockActor).toHaveBeenCalledWith("harshmaur/reddit-scraper");
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart.mock.calls[0][0]).toMatchObject({
      searchTerms: request.searchTerms,
      searchTime: "week",
      searchSort: "relevance",
    });
    expect(mockStart.mock.calls[0][0]).not.toHaveProperty("maxPostsCount");
    expect(mockStart.mock.calls[0][1]).toEqual({
      build: "latest",
      maxTotalChargeUsd: 0.4,
      log: null,
    });
    expect(run).toEqual({
      runId: "run-1",
      datasetId: "dataset-1",
      status: "READY",
    });
  });

  it("loads an existing run by saved Run ID", async () => {
    mockGet.mockResolvedValue({
      id: "run-1",
      defaultDatasetId: "dataset-1",
      status: "ABORTED",
    });

    const provider = new HarshMaurRedditScraper();
    await expect(provider.getRun("run-1", { waitForFinishSecs: 20 })).resolves.toEqual({
      runId: "run-1",
      datasetId: "dataset-1",
      status: "ABORTED",
    });
    expect(mockRun).toHaveBeenCalledWith("run-1");
    expect(mockGet).toHaveBeenCalledWith({ waitForFinish: 20 });
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("lists one dataset page from the saved offset", async () => {
    mockListItems.mockResolvedValue({
      items: [{ id: "t3_a" }, { id: "t3_b" }],
      offset: 1000,
      count: 2,
      total: 1002,
    });

    const provider = new HarshMaurRedditScraper();
    await expect(provider.listDatasetPage("dataset-1", 1000, 1000)).resolves.toEqual({
      items: [{ id: "t3_a" }, { id: "t3_b" }],
      offset: 1000,
      count: 2,
      total: 1002,
    });
    expect(mockDataset).toHaveBeenCalledWith("dataset-1");
    expect(mockListItems).toHaveBeenCalledWith({ offset: 1000, limit: 1000 });
  });
});
