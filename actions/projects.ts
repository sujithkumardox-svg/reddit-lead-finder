"use server";

import { revalidatePath } from "next/cache";

import { analyzeCustomerDescription, analyzeFetchedWebsite } from "@/lib/ai/analyze-website";
import { checkWebsiteDomain } from "@/lib/ai/check-website-reachable";
import { resolveWebsiteExtraction } from "@/lib/ai/fetch-website-content";
import { renderWebsiteContent } from "@/lib/ai/render-website-content";
import { deriveProjectNameFromUrl, normalizeWebsiteUrl } from "@/lib/ai/website-url";
import { createClient } from "@/lib/supabase/server";
import { createProject, updateProject } from "@/services/projects";
import type { ProjectDraft } from "@/types/project";

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type WebsiteValidationCode =
  | "invalid_format"
  | "domain_not_found"
  | "unsafe"
  | "auth";

export type WebsiteValidation = {
  status: "resolved" | "dns_timeout";
  websiteUrl: string;
  faviconUrl: string;
};

export type WebsiteActionFailure = {
  ok: false;
  error: string;
  code?: WebsiteValidationCode;
};

export type AnalyzeWebsiteData =
  | { kind: "draft"; draft: ProjectDraft; source: "website" | "description" }
  | { kind: "confirm_redirect"; submittedUrl: string; nextUrl: string }
  | { kind: "needs_description"; submittedUrl: string };

/**
 * Format plus DNS only. No HTTP request and no page download. A resolver
 * timeout stays distinct from a malformed URL and still returns the
 * normalized address so the customer can continue.
 */
export async function validateWebsiteAction(
  rawUrl: string,
): Promise<{ ok: true; data: WebsiteValidation } | WebsiteActionFailure> {
  const user = await signedInUser();
  if (!user) {
    return { ok: false, error: "You must be signed in to create a project.", code: "auth" };
  }

  let websiteUrl: string;
  try {
    websiteUrl = normalizeWebsiteUrl(rawUrl);
  } catch {
    return { ok: false, error: "Please enter a valid website URL.", code: "invalid_format" };
  }

  const domain = await checkWebsiteDomain(websiteUrl);
  if (domain.status === "not_found") {
    return { ok: false, error: "We couldn't find that domain.", code: "domain_not_found" };
  }
  if (domain.status === "unsafe") {
    return { ok: false, error: "That website address can't be used.", code: "unsafe" };
  }

  return {
    ok: true,
    data: {
      status: domain.status === "timeout" ? "dns_timeout" : "resolved",
      websiteUrl,
      faviconUrl: `https://www.google.com/s2/favicons?sz=64&domain=${new URL(websiteUrl).hostname}`,
    },
  };
}

/**
 * Fetches and, when the page text is usable, analyzes the submitted website.
 * The stored website URL is always the normalized URL the customer entered.
 */
export async function analyzeWebsiteAction(
  rawUrl: string,
): Promise<{ ok: true; data: AnalyzeWebsiteData } | WebsiteActionFailure> {
  const user = await signedInUser();
  if (!user) {
    return { ok: false, error: "You must be signed in to create a project.", code: "auth" };
  }

  let websiteUrl: string;
  try {
    websiteUrl = normalizeWebsiteUrl(rawUrl);
  } catch {
    return { ok: false, error: "Please enter a valid website URL.", code: "invalid_format" };
  }

  return analyzeSubmittedWebsite(websiteUrl);
}

/**
 * Continues a cross-domain redirect only when `nextUrl` is the hop the
 * guarded fetch actually stopped on. Any other destination is refused.
 */
export async function confirmWebsiteRedirectAction(
  rawSubmittedUrl: string,
  nextUrl: string,
): Promise<{ ok: true; data: AnalyzeWebsiteData } | WebsiteActionFailure> {
  const user = await signedInUser();
  if (!user) {
    return { ok: false, error: "You must be signed in to create a project.", code: "auth" };
  }

  let websiteUrl: string;
  try {
    websiteUrl = normalizeWebsiteUrl(rawSubmittedUrl);
    normalizeWebsiteUrl(nextUrl);
  } catch {
    return { ok: false, error: "Please enter a valid website URL.", code: "invalid_format" };
  }

  return analyzeSubmittedWebsite(websiteUrl, nextUrl);
}

/**
 * Generates onboarding fields from the customer's description. The project
 * URL remains the submitted website, and the model is not told a page was read.
 */
export async function analyzeDescriptionAction(
  rawSubmittedUrl: string,
  description: string,
): Promise<{ ok: true; data: AnalyzeWebsiteData } | WebsiteActionFailure> {
  const user = await signedInUser();
  if (!user) {
    return { ok: false, error: "You must be signed in to create a project.", code: "auth" };
  }

  let websiteUrl: string;
  try {
    websiteUrl = normalizeWebsiteUrl(rawSubmittedUrl);
  } catch {
    return { ok: false, error: "Please enter a valid website URL.", code: "invalid_format" };
  }

  if (!description.trim()) {
    return { ok: false, error: "Enter a short description of the product or business." };
  }

  try {
    const analysis = await analyzeCustomerDescription(websiteUrl, description);
    return { ok: true, data: { kind: "draft", source: "description", draft: draftFrom(websiteUrl, analysis) } };
  } catch (error) {
    console.error("Description analysis failed:", error);
    return { ok: false, error: "We couldn't analyze that description. Please try again." };
  }
}

async function analyzeSubmittedWebsite(
  websiteUrl: string,
  confirmedUrl?: string,
): Promise<{ ok: true; data: AnalyzeWebsiteData } | WebsiteActionFailure> {
  try {
    const extraction = await resolveWebsiteExtraction(websiteUrl, {
      confirmedUrl,
      render: (url) => renderWebsiteContent(url),
    });

    if (extraction.outcome === "rejected") {
      return { ok: false, error: "That website address can't be used.", code: "unsafe" };
    }
    if (extraction.outcome === "confirmation_required") {
      return {
        ok: true,
        data: { kind: "confirm_redirect", submittedUrl: websiteUrl, nextUrl: extraction.nextUrl },
      };
    }
    if (extraction.outcome === "needs_description") {
      return { ok: true, data: { kind: "needs_description", submittedUrl: websiteUrl } };
    }

    const analysis = await analyzeFetchedWebsite({
      submittedUrl: websiteUrl,
      finalUrl: extraction.finalUrl,
      chain: extraction.chain,
      content: extraction.content,
    });
    return { ok: true, data: { kind: "draft", source: "website", draft: draftFrom(websiteUrl, analysis) } };
  } catch (error) {
    console.error("Website analysis failed:", error);
    return {
      ok: false,
      error: "We couldn't analyze that website. Double-check the URL and try again.",
    };
  }
}

function draftFrom(websiteUrl: string, analysis: Awaited<ReturnType<typeof analyzeFetchedWebsite>>): ProjectDraft {
  return {
    name: deriveProjectNameFromUrl(websiteUrl),
    websiteUrl,
    ...analysis,
  };
}

async function signedInUser(): Promise<{ id: string } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? { id: user.id } : null;
}

/**
 * Step 2 of the Create Project wizard: persists the (possibly edited) draft
 * as a real project row.
 */
export async function createProjectAction(
  draft: ProjectDraft,
): Promise<ActionResult<{ id: string }>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, error: "You must be signed in to create a project." };
  }

  const description = draft.description.trim();
  if (!description) {
    return { ok: false, error: "Business description can't be empty." };
  }

  let websiteUrl: string;
  try {
    websiteUrl = normalizeWebsiteUrl(draft.websiteUrl);
  } catch {
    return { ok: false, error: "Invalid website URL." };
  }

  try {
    const id = await createProject(user.id, {
      name: draft.name,
      websiteUrl,
      description,
      keywords: sanitizeList(draft.keywords),
      intentPhrases: sanitizeList(draft.intentPhrases),
      painPhrases: sanitizeList(draft.painPhrases),
      competitors: sanitizeList(draft.competitors),
      hiddenKeywords: sanitizeList(draft.hiddenKeywords),
      hiddenSubreddits: sanitizeList(draft.hiddenSubreddits),
    });

    revalidatePath("/projects");

    return { ok: true, data: { id } };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to create project.",
    };
  }
}

export type UpdateProjectFields = {
  description: string;
  keywords: string[];
  intentPhrases: string[];
  painPhrases: string[];
  competitors: string[];
};

/**
 * Persists edits made on the Project Details page. Only updates the
 * editable onboarding fields on the existing project row - never reruns AI
 * onboarding and never touches fields the user didn't edit.
 */
export async function updateProjectAction(
  projectId: string,
  fields: UpdateProjectFields,
): Promise<ActionResult<null>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, error: "You must be signed in to save changes." };
  }

  const description = fields.description.trim();
  if (!description) {
    return { ok: false, error: "Business description can't be empty." };
  }

  try {
    await updateProject(user.id, projectId, {
      description,
      keywords: sanitizeList(fields.keywords),
      intentPhrases: sanitizeList(fields.intentPhrases),
      painPhrases: sanitizeList(fields.painPhrases),
      competitors: sanitizeList(fields.competitors),
    });

    revalidatePath(`/projects/${projectId}`);

    return { ok: true, data: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to save changes.",
    };
  }
}

function sanitizeList(items: string[]): string[] {
  return items.map((item) => item.trim()).filter(Boolean);
}
