/** SNAP for the first month. The pinned rules can't count it from the day of
 *  the application, so a call that asks for it gets the reason, and the next one
 *  without it a full month. */
import { describe, expect, it } from "vitest";

import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { buildRequest, type Facts } from "./request-builder";
import { tools } from "./tools";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const REASON = "SNAP encoding can't calculate the first month yet: that month counts only from the day of the application, so its amount is smaller than a full month's";
const ASKS: Array<[slug: string, state: string, slot: string, value: boolean | string]> = [
  ["us-ca-snap", "California", "household_initial_month", true],
  ["us-ny-snap", "New York", "household_initial_month", true],
  ["us-co-snap", "Colorado", "initial_application_month", true],
  ["us-co-snap", "Colorado", "application_date", "2026-01-16"],
];
const run = async (name: "compute" | "lookup_value", args: object) =>
  (await (tools[name].execute as unknown as (args: object, options: object) => Promise<object>)(args, { toolCallId: "t", messages: [] })) as Record<string, any>;

describe("a fact that asks for the first month", () => {
  it.each(ASKS)("%s: comes back with the reason, wherever it stands", async (program, state, slot, value) => {
    const { facts } = answers(program);
    for (const [supplied, path] of [
      [{ facts: { ...facts, [slot]: value } }, `facts.${slot}`],
      [{ facts, members: [{ facts: { [slot]: value } }] }, `members[0].facts.${slot}`],
    ] as const) {
      for (const result of [await run("compute", { program, ...supplied }), await run("lookup_value", { program, output: "snap_benefit", ...supplied })]) {
        expect(result).toMatchObject({ kind: "not_settable_input", slot, path, error: `not settable by the assistant: Axiom's ${state} ${REASON}` });
      }
    }
  });

  it("that it isn't the first month can still be said, as before", () => {
    for (const [slug, , slot, value] of ASKS) if (value === true) {
      const program = getProgram(slug)!;
      const inputs = (facts: Facts) => buildRequest({ program, period: "2026-01", facts }).request.dataset.inputs;
      expect(inputs({ [slot]: false }), slug).toEqual(inputs({}));
    }
  });
});

describe.skipIf(!hasEngine)("the call without it, on the real engine", () => {
  it.each(["us-ca-snap", "us-ny-snap", "us-co-snap"])("%s: gives a full month", async (program) => {
    const result = await run("compute", { program, period: "2026-01", ...answers(program) });
    expect(Object.fromEntries(result.outputs.map((o: { name: string; value: unknown }) => [o.name, o.value]))).toMatchObject({ snap_eligible: "holds", snap_benefit: 298 });
  });

  it("us-co-snap: still asks an age that the amount hangs on", async () => {
    // $298 for a child, $0 for an adult of 18 to 59 with four countable months.
    const { facts } = answers("us-co-snap");
    const household = {
      program: "us-co-snap", period: "2026-10", facts: { ...facts, other_gain_or_benefit_payments: 300, household_shelter_costs_incurred: 600 } as Facts,
      members: [{ facts: { snap_abawd_countable_months_in_three_year_period: 4 } }],
    };
    expect(await run("compute", { ...household, facts: { ...household.facts, initial_application_month: true } })).toMatchObject({ kind: "not_settable_input" });
    const { applied } = await run("compute", household);
    expect(applied.unstated_ages).toHaveLength(1);
    expect(applied.notes.join("\n")).toMatch(/for member_age 18 to 59 it is snap_benefit 0, .*say the amount depends on their age, and ask their age\./);
  });
});
