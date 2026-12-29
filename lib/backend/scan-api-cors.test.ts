import { describe, expect, it } from "vitest";

import {
  corsHeaders,
  corsHeadersForRequestOrigin,
  decideCorsOrigin,
  readAllowedFrontendOrigins,
  readFrontendOrigin,
} from "@/lib/backend/scan-api-cors";

describe("scan API CORS", () => {
  it("accepts only valid configured frontend origins", () => {
    expect(readFrontendOrigin("https://app.example.com/")).toBe("https://app.example.com");
    expect(readFrontendOrigin("*")).toBeNull();
    expect(decideCorsOrigin("https://app.example.com", ["https://app.example.com"])).toEqual({
      ok: true,
      origin: "https://app.example.com",
    });
    expect(decideCorsOrigin("https://evil.example.com", ["https://app.example.com"])).toEqual({
      ok: false,
      status: 403,
      error: "Origin is not allowed.",
    });
  });

  it("rejects malformed origins, paths, credentials, wildcards, and invalid schemes", () => {
    expect(readFrontendOrigin("not-a-url")).toBeNull();
    expect(readFrontendOrigin("https://app.example.com/app")).toBeNull();
    expect(readFrontendOrigin("https://user:pass@app.example.com")).toBeNull();
    expect(readFrontendOrigin("ftp://app.example.com")).toBeNull();
    expect(readFrontendOrigin("https://*.example.com")).toBeNull();
    expect(readAllowedFrontendOrigins("https://app.example.com/path", undefined)).toBeNull();
  });

  it("supports a comma-separated allowlist of exact origins", () => {
    expect(
      readAllowedFrontendOrigins(
        "https://app.example.com",
        "http://localhost:3000, https://preview.example.com",
      ),
    ).toEqual([
      "https://app.example.com",
      "http://localhost:3000",
      "https://preview.example.com",
    ]);
    expect(
      decideCorsOrigin("https://preview.example.com", [
        "https://app.example.com",
        "https://preview.example.com",
      ]),
    ).toEqual({
      ok: true,
      origin: "https://preview.example.com",
    });
  });

  it("does not use a wildcard origin header", () => {
    expect(corsHeaders("https://app.example.com")["Access-Control-Allow-Origin"]).toBe(
      "https://app.example.com",
    );
    expect(corsHeaders("https://app.example.com")["Access-Control-Allow-Headers"]).toContain(
      "Authorization",
    );
  });

  it("returns CORS headers only for an allowed request origin", () => {
    expect(
      corsHeadersForRequestOrigin("https://app.example.com"),
    ).toEqual({});
    process.env.FRONTEND_ORIGIN = "https://app.example.com";
    expect(corsHeadersForRequestOrigin("https://app.example.com")["Access-Control-Allow-Origin"]).toBe(
      "https://app.example.com",
    );
    expect(corsHeadersForRequestOrigin("https://evil.example.com")).toEqual({});
    delete process.env.FRONTEND_ORIGIN;
  });
});
