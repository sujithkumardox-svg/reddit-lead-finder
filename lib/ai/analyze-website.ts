import "server-only";

import { google } from "@ai-sdk/google";
import { generateObject } from "ai";
import { z } from "zod";

import {
  isUsablePageContent,
  type RedirectHop,
  type WebsiteContent,
} from "@/lib/ai/fetch-website-content";
import type { WebsiteAnalysis } from "@/types/project";

const AI_MODEL = process.env.AI_MODEL || "gemini-3.5-flash";

export const WEBSITE_ANALYSIS_SYSTEM_PROMPT =
  "You are a market research assistant for a Reddit lead-generation tool. Given a website's content, infer what the business does and generate structured data used to find potential customers discussing related problems on Reddit. Be specific to this business, not generic. Respond only with data grounded in the provided content.";

export const websiteAnalysisSchema = z.object({
  description: z
    .string()
    .describe(
      "A 2-4 sentence description of what the business/product does and who it is for.",
    ),
  keywords: z
    .array(z.string())
    .describe(
      "Around 20 keywords and short phrases people would use when searching for or discussing this kind of product.",
    ),
  hiddenKeywordVariations: z
    .array(z.string())
    .describe(
      "Up to 100 additional keyword variations, synonyms, misspellings, and long-tail phrasings for internal lead matching. This list is never shown to the end user.",
    ),
  intentPhrases: z
    .array(z.string())
    .describe(
      "Around 15 short phrases that signal someone is actively looking for a solution like this (e.g. 'best tool for...', 'looking for an alternative to...').",
    ),
  painPhrases: z
    .array(z.string())
    .describe(
      "Around 15 short phrases that signal someone is frustrated with, or complaining about, the problem this business solves.",
    ),
  competitors: z
    .array(z.string())
    .describe(
      "Generate up to 5 real, direct competitors that solve a very similar problem for the same target audience as this business. Return only real, existing companies. Never invent or hallucinate company names. If fewer than 5 highly relevant competitors exist, return fewer competitors instead of guessing. Do not include unrelated software, companies from different industries, or generic tools. Avoid duplicate competitors. Return only competitor names with no descriptions, explanations, website URLs, numbering, markdown, or extra text.",
    ),
  hiddenSubreddits: z
    .array(z.string())
    .describe(
      "Exactly 10 real subreddit names (no 'r/' prefix) where this business's target audience actively discusses this problem, asks related questions, seeks recommendations, or shares relevant experiences. Prefer active, relevant subreddits over broad or unrelated ones. Return only subreddit names with no explanations. This list is never shown to the end user.",
    ),
});

export type WebsiteAnalysisSource = {
  submittedUrl: string;
  finalUrl: string;
  chain: RedirectHop[];
  content: WebsiteContent;
};

/**
 * Runs the existing onboarding generator on usable page text. The system
 * prompt and schema are unchanged. Empty, title-only, and challenge text
 * never reach the model.
 */
export async function analyzeFetchedWebsite(source: WebsiteAnalysisSource): Promise<WebsiteAnalysis> {
  if (!isUsablePageContent(source.content)) {
    throw new Error("Website content is not usable.");
  }

  const hops = source.chain
    .filter((hop) => hop.location)
    .map((hop) => `${hop.url} -> ${hop.location}`)
    .join("\n");
  const prompt = [
    `Submitted URL: ${source.submittedUrl}`,
    `Final URL: ${source.finalUrl}`,
    hops ? `Redirects:\n${hops}` : "Redirects: none",
    contentPrompt(source.submittedUrl, source.content),
  ].join("\n\n");

  return generateWebsiteAnalysis(prompt);
}

/**
 * Same generator, with the customer's description as the only source text.
 */
export async function analyzeCustomerDescription(
  submittedUrl: string,
  description: string,
): Promise<WebsiteAnalysis> {
  const text = description.trim();
  if (!text) throw new Error("Business description can't be empty.");

  const prompt = [
    "Source: customer-provided description. No website page was fetched.",
    `Submitted URL: ${submittedUrl}`,
    [`Website URL: ${submittedUrl}`, `Page content:\n${text}`].join("\n\n"),
  ].join("\n\n");

  return generateWebsiteAnalysis(prompt);
}

function contentPrompt(submittedUrl: string, content: WebsiteContent): string {
  return [
    `Website URL: ${submittedUrl}`,
    content.title && `Page title: ${content.title}`,
    content.metaDescription && `Meta description: ${content.metaDescription}`,
    content.headings.length > 0 && `Headings: ${content.headings.join(" | ")}`,
    `Page content:\n${content.bodyText}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function generateWebsiteAnalysis(prompt: string): Promise<WebsiteAnalysis> {
  const { object } = await generateObject({
    model: google(AI_MODEL),
    schema: websiteAnalysisSchema,
    system: WEBSITE_ANALYSIS_SYSTEM_PROMPT,
    prompt,
  });

  return {
    description: object.description.trim(),
    keywords: dedupeAndTrim(object.keywords),
    hiddenKeywords: dedupeAndTrim(object.hiddenKeywordVariations),
    intentPhrases: dedupeAndTrim(object.intentPhrases),
    painPhrases: dedupeAndTrim(object.painPhrases),
    competitors: dedupeAndTrim(object.competitors),
    hiddenSubreddits: dedupeAndTrim(object.hiddenSubreddits),
  };
}

function dedupeAndTrim(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of items) {
    const trimmed = item.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }

  return result;
}
