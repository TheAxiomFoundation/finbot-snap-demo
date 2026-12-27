import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import artifactsLock from "../../artifacts.lock.json";
import { getCatalog } from "./catalog";
import {
  PIN_AS_OF_LINE,
  PIN_ENGINE_REF,
  PIN_RELEASE_DATE,
  PIN_RELEASE_TAG,
  PIN_RULESPEC_SHA,
  formatPinAsOf,
  releaseDateForPin,
} from "./pin-stamp";

describe("pin as-of stamp", () => {
  it("stays consistent across artifacts.lock.json, generated catalog, and README", () => {
    expect(PIN_RELEASE_TAG).toBe(`program-artifacts-${PIN_RULESPEC_SHA.slice(0, 12)}`);
    expect(PIN_RELEASE_DATE).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    expect(releaseDateForPin("program-artifacts-16a667719019", "98af0dcec5a09e1dca12d1458e08ccb02516c1ef")).toBe(
      "Oct 9, 2026",
    );

    const catalog = getCatalog();
    expect(catalog.release_tag).toBe(PIN_RELEASE_TAG);
    expect(catalog.corpus_sha).toBe(PIN_RULESPEC_SHA);

    expect(PIN_AS_OF_LINE).toBe(
      `As of ${PIN_RELEASE_DATE}: rulespec-us ${PIN_RELEASE_TAG} (${PIN_RULESPEC_SHA.slice(0, 8)}), axiom-rules-engine ${PIN_ENGINE_REF.slice(0, 8)}.`,
    );

    const readme = readFileSync(path.resolve(__dirname, "../../README.md"), "utf8");
    expect(readme).toContain(PIN_AS_OF_LINE);
  });

  it("refuses an unrecorded release tag or engine ref so pin bumps cannot leave a stale date", () => {
    expect(() =>
      releaseDateForPin("program-artifacts-000000000000", PIN_ENGINE_REF),
    ).toThrow(/Missing verified pin date/);
    expect(() =>
      releaseDateForPin(PIN_RELEASE_TAG, "0000000000000000000000000000000000000000"),
    ).toThrow(/Missing verified pin date/);
    expect(() =>
      formatPinAsOf({
        ...artifactsLock,
        engine: { ...artifactsLock.engine, ref: "0000000000000000000000000000000000000000" },
      }),
    ).toThrow(/Missing verified pin date/);
  });
});
