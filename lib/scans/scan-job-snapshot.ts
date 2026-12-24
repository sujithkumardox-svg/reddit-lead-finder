import type { ScanJobSearchSnapshot } from "@/types/scan-jobs";

export const SCAN_JOB_KEYWORD_TERM_COUNT = 13;
export const SCAN_JOB_INTENT_TERM_COUNT = 6;
export const SCAN_JOB_PAIN_TERM_COUNT = 6;
export const SCAN_JOB_SEARCH_TERM_COUNT = 25;

export class ScanJobSnapshotError extends Error {
  readonly code:
    | "invalid_term_count"
    | "blank_term"
    | "missing_term"
    | "combined_terms_mismatch";

  constructor(
    message: string,
    code: ScanJobSnapshotError["code"],
  ) {
    super(message);
    this.name = "ScanJobSnapshotError";
    this.code = code;
  }
}

function isBlankTerm(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "";
}

function normalizeTermList(
  terms: unknown,
  expectedCount: number,
  label: string,
): string[] {
  if (!Array.isArray(terms)) {
    throw new ScanJobSnapshotError(
      `${label} must be an array of ${expectedCount} terms.`,
      "invalid_term_count",
    );
  }

  if (terms.length !== expectedCount) {
    throw new ScanJobSnapshotError(
      `${label} must contain exactly ${expectedCount} terms.`,
      "invalid_term_count",
    );
  }

  return terms.map((term, index) => {
    if (term == null) {
      throw new ScanJobSnapshotError(
        `${label} term ${index + 1} is missing.`,
        "missing_term",
      );
    }
    if (isBlankTerm(term)) {
      throw new ScanJobSnapshotError(
        `${label} term ${index + 1} is blank.`,
        "blank_term",
      );
    }
    return (term as string).trim();
  });
}

/**
 * Validates and normalizes the exact 13/6/6/25 snapshot stored on an
 * accepted scan job. Competitors, hidden keywords, and subreddits are
 * never included.
 */
export function validateScanJobSearchSnapshot(input: {
  keywordTerms: unknown;
  intentTerms: unknown;
  painTerms: unknown;
  searchTerms?: unknown;
}): ScanJobSearchSnapshot {
  const keywordTerms = normalizeTermList(
    input.keywordTerms,
    SCAN_JOB_KEYWORD_TERM_COUNT,
    "Keyword terms",
  );
  const intentTerms = normalizeTermList(
    input.intentTerms,
    SCAN_JOB_INTENT_TERM_COUNT,
    "Intent phrases",
  );
  const painTerms = normalizeTermList(
    input.painTerms,
    SCAN_JOB_PAIN_TERM_COUNT,
    "Pain phrases",
  );
  const searchTerms = [...keywordTerms, ...intentTerms, ...painTerms];

  if (input.searchTerms !== undefined) {
    const provided = normalizeTermList(
      input.searchTerms,
      SCAN_JOB_SEARCH_TERM_COUNT,
      "Combined search terms",
    );
    if (provided.some((term, index) => term !== searchTerms[index])) {
      throw new ScanJobSnapshotError(
        "Combined search terms must equal the 13 keyword terms, then 6 intent phrases, then 6 pain phrases.",
        "combined_terms_mismatch",
      );
    }
  }

  return {
    keywordTerms,
    intentTerms,
    painTerms,
    searchTerms,
  };
}

/**
 * Builds the accepted snapshot from a project's stored search fields.
 * Does not slice, pad, or invent terms.
 */
export function buildScanJobSearchSnapshot(source: {
  keywords: unknown;
  intentPhrases: unknown;
  painPhrases: unknown;
}): ScanJobSearchSnapshot {
  return validateScanJobSearchSnapshot({
    keywordTerms: source.keywords,
    intentTerms: source.intentPhrases,
    painTerms: source.painPhrases,
  });
}
