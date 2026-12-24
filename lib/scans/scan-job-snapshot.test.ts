import { describe, expect, it } from "vitest";

import {
  ScanJobSnapshotError,
  buildScanJobSearchSnapshot,
  validateScanJobSearchSnapshot,
} from "@/lib/scans/scan-job-snapshot";

function numbered(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);
}

function validSnapshotInput() {
  return {
    keywordTerms: numbered("keyword", 13),
    intentTerms: numbered("intent", 6),
    painTerms: numbered("pain", 6),
  };
}

describe("validateScanJobSearchSnapshot", () => {
  it("accepts a valid 13/6/6/25 snapshot and concatenates the three arrays", () => {
    const input = validSnapshotInput();
    const snapshot = validateScanJobSearchSnapshot(input);

    expect(snapshot.keywordTerms).toHaveLength(13);
    expect(snapshot.intentTerms).toHaveLength(6);
    expect(snapshot.painTerms).toHaveLength(6);
    expect(snapshot.searchTerms).toHaveLength(25);
    expect(snapshot.searchTerms).toEqual([
      ...input.keywordTerms,
      ...input.intentTerms,
      ...input.painTerms,
    ]);
  });

  it("rejects invalid keyword, intent, or pain counts", () => {
    expect(() =>
      validateScanJobSearchSnapshot({
        ...validSnapshotInput(),
        keywordTerms: numbered("keyword", 12),
      }),
    ).toThrow(ScanJobSnapshotError);

    expect(() =>
      validateScanJobSearchSnapshot({
        ...validSnapshotInput(),
        intentTerms: numbered("intent", 5),
      }),
    ).toThrow(/exactly 6 terms/);

    expect(() =>
      validateScanJobSearchSnapshot({
        ...validSnapshotInput(),
        painTerms: numbered("pain", 7),
      }),
    ).toThrow(/exactly 6 terms/);
  });

  it("rejects a combined search-term list that is not 25 terms", () => {
    const input = validSnapshotInput();
    expect(() =>
      validateScanJobSearchSnapshot({
        ...input,
        searchTerms: numbered("term", 24),
      }),
    ).toThrow(/exactly 25 terms/);
  });

  it("rejects combined terms that are not the concatenation of the three arrays", () => {
    const input = validSnapshotInput();
    expect(() =>
      validateScanJobSearchSnapshot({
        ...input,
        searchTerms: [
          ...input.intentTerms,
          ...input.keywordTerms,
          ...input.painTerms,
          "extra",
        ].slice(0, 25),
      }),
    ).toThrow(/must equal/);
  });

  it("rejects blank or missing search terms", () => {
    const blankKeyword = validSnapshotInput();
    blankKeyword.keywordTerms[0] = "   ";
    expect(() => validateScanJobSearchSnapshot(blankKeyword)).toThrow(/blank/);

    const missingIntent = validSnapshotInput();
    missingIntent.intentTerms[2] = null as unknown as string;
    expect(() => validateScanJobSearchSnapshot(missingIntent)).toThrow(/missing/);

    const emptyPain = validSnapshotInput();
    emptyPain.painTerms[5] = "";
    expect(() => validateScanJobSearchSnapshot(emptyPain)).toThrow(/blank/);
  });

  it("builds a snapshot from stored project fields without including extra categories", () => {
    const snapshot = buildScanJobSearchSnapshot({
      keywords: numbered("keyword", 13),
      intentPhrases: numbered("intent", 6),
      painPhrases: numbered("pain", 6),
    });

    expect(snapshot.searchTerms).toHaveLength(25);
    expect(snapshot.searchTerms[0]).toBe("keyword-1");
    expect(snapshot.searchTerms[13]).toBe("intent-1");
    expect(snapshot.searchTerms[19]).toBe("pain-1");
  });
});
