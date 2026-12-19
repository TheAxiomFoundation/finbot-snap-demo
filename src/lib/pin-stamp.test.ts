import { describe, expect, it } from "vitest";

import artifactsLock from "../../artifacts.lock.json";
import {
  PIN_AS_OF_LINE,
  PIN_ENGINE_REF,
  PIN_RELEASE_DATE,
  PIN_RELEASE_TAG,
  PIN_RULESPEC_SHA,
  formatPinAsOf,
  releaseDateForTag,
} from "./pin-stamp";

describe("pin as-of stamp", () => {
  it("matches artifacts.lock.json", () => {
    expect(PIN_RELEASE_TAG).toBe(artifactsLock.release_tag);
    expect(PIN_RULESPEC_SHA).toBe(artifactsLock.corpus_sha);
    expect(PIN_ENGINE_REF).toBe(artifactsLock.engine.ref);
    expect(PIN_RELEASE_DATE).toBe("Oct 9, 2026");
    expect(PIN_AS_OF_LINE).toBe(
      `As of ${PIN_RELEASE_DATE}: rulespec-us ${artifactsLock.release_tag} (${artifactsLock.corpus_sha.slice(0, 8)}), axiom-rules-engine ${artifactsLock.engine.ref.slice(0, 8)}.`,
    );
  });

  it("refuses an unrecorded release tag so pin bumps cannot leave a stale date", () => {
    expect(() => releaseDateForTag("program-artifacts-000000000000")).toThrow(
      /Missing verified release date/,
    );
    expect(() =>
      formatPinAsOf({
        ...artifactsLock,
        release_tag: "program-artifacts-000000000000",
      }),
    ).toThrow(/Missing verified release date/);
  });
});
