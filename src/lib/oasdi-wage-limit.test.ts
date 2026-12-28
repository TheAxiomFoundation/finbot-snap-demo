import { describe, expect, it } from "vitest";

import { getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { buildRequest } from "./request-builder";

const NOTE = "Usually, count wages from each employer only up to the annual limit for the year you ask about. In 2026 that limit is $184,500. If the business got a new owner during the year, what the old owner paid you may count toward the same limit.";

describe("Social Security wage limit", () => {
  const program = getProgram("us-oasdi-wage-tax")!;

  it("is named where the assistant reads what the program covers", () => {
    expect(describeProgramPayload(program).disclosures.filter((n) => n.includes(NOTE))).toHaveLength(1);
  });

  it("is disclosed with every result, whatever the wages", () => {
    for (const wages of [0, 95_000, 184_500, 250_000]) {
      const { applied } = buildRequest({ program, facts: { wages } });
      expect(applied.disclosures.filter((n) => n.includes(NOTE))).toHaveLength(1);
      expect(applied.facts_applied.wages).toBe(wages);
    }
  });
});
