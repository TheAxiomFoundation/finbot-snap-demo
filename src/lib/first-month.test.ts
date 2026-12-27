/** SNAP for the first month: the tools calculate as asked, then a full month,
 *  and the app prints what the first payment leaves out. What the visitor sees,
 *  and a failure in between, are tested through the chat's own route
 *  (paused-answer.test.ts). */
import { describe, expect, it } from "vitest";

import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import type { Facts } from "./request-builder";
import { tools } from "./tools";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const SHARE = "snap_initial_month_prorated_allotment";
const NOT_DETERMINED = "snap_not_determined";
/** For each State the first month's facts, the slot for earnings, and what one
 *  person gets for a full month in January 2026 on $0, $900, $1,300, $1,600 and
 *  $9,000 of them: $298 less 30% of what is left after 20% and $209, and at
 *  least $24. Colorado's own check refuses the last two as asked. */
const FIRST: Record<string, { facts: Facts; earned: string; amounts: Array<number | string> }> = {
  "us-ca-snap": { facts: { household_initial_month: true }, earned: "snap_gross_monthly_earned_income", amounts: [298, 144, 48, 24, 0] },
  "us-ny-snap": { facts: { household_initial_month: true }, earned: "snap_gross_monthly_earned_income", amounts: [298, 144, 48, 24, 0] },
  "us-co-snap": { facts: { initial_application_month: true, application_date: "2026-01-16" }, earned: "snap_countable_earned_income", amounts: [298, 144, 48, NOT_DETERMINED, NOT_DETERMINED] },
};
const slugs = Object.keys(FIRST);

type Result = Record<string, unknown> & { outputs: Array<{ name: string; value: unknown }>; taken_as_given: { full_month?: true }; applied: { notes: string[]; unstated_ages?: object[] } };
const run = async (name: "compute" | "lookup_value", args: object) => {
  const { _ms, ...result } = await (tools[name].execute as unknown as (args: object, options: object) => Promise<Result>)(args, { toolCallId: "t", messages: [] });
  expect(typeof _ms).toBe("number");
  return result as Result;
};
const valueOf = (result: Result, name: string) => result.outputs.find((o) => o.name === name)?.value;

describe.skipIf(!hasEngine)("on the real engine", () => {
  it.each(slugs)("%s: gives the full month's result, and says that it is one", async (program) => {
    const { facts: first, earned, amounts } = FIRST[program];
    for (const [i, income] of [0, 900, 1300, 1600, 9000].entries()) {
      const facts = { ...answers(program).facts, [earned]: income };
      const result = await run("compute", { program, period: "2026-01", facts: { ...facts, ...first } });
      const looked = await run("lookup_value", { program, output: "snap_benefit", period: "2026-01", facts: { ...facts, ...first } });
      const amount = amounts[i];
      if (typeof amount === "string") {
        expect([result.kind, looked.kind], String(income)).toEqual([amount, amount]);
        continue;
      }
      expect([valueOf(result, "snap_benefit"), looked.value], String(income)).toEqual([amount, amount]);
      expect([valueOf(result, "snap_eligible"), result.taken_as_given.full_month, looked.taken_as_given.full_month], String(income))
        .toEqual(amount > 0 ? ["holds", true, true] : ["not_holds", undefined, undefined]);
      const full = await run("compute", { program, period: "2026-01", facts });
      if (amount > 0) expect(result, String(income)).toEqual({ ...full, taken_as_given: { ...full.taken_as_given, full_month: true } });
    }
  }, 60_000);

  it("uses a stated share as before, $0 too", async () => {
    for (const program of ["us-ca-snap", "us-ny-snap"]) {
      for (const share of [153, 0]) {
        const facts = { ...answers(program).facts, household_initial_month: true, [SHARE]: share };
        const result = await run("compute", { program, period: "2026-01", facts });
        const looked = await run("lookup_value", { program, output: "snap_benefit", period: "2026-01", facts });
        expect([valueOf(result, "snap_benefit"), looked.value], program).toEqual([share, share]);
        expect([result.taken_as_given.full_month, looked.taken_as_given.full_month], program).toEqual([undefined, undefined]);
      }
    }
  });

  it("still names facts of a member that speak against the household's, and text in place of true or false", async () => {
    const household = (program: string, first: Facts, member: Facts) =>
      run("compute", { program, period: "2026-01", facts: { ...answers(program).facts, ...first }, members: [{ facts: member }] });
    const flag = { household_initial_month: true };
    expect(await household("us-ny-snap", flag, { household_initial_month: false })).toHaveProperty("kind", "not_member_input");
    expect(await household("us-ny-snap", flag, { household_initial_month: "false" })).toHaveProperty("kind", "not_boolean_input");
    const colorado = FIRST["us-co-snap"].facts;
    expect(await household("us-co-snap", colorado, { application_date: "2026-01-06" })).toHaveProperty("kind", "not_member_input");
    // A copy of the household's own value is none.
    for (const [program, first] of [["us-ny-snap", flag], ["us-co-snap", colorado]] as const) {
      expect(valueOf(await household(program, first, first), "snap_benefit"), program).toBe(298);
    }
  });

  it("keeps a \"not eligible\", the table values and the judgments with the fact", async () => {
    for (const program of slugs) {
      const facts = { ...answers(program).facts, ...FIRST[program].facts };
      expect(await run("lookup_value", { program, output: "snap_maximum_allotment", period: "2026-01", facts }), program).toMatchObject({ value: 298 });
      expect(await run("lookup_value", { program, output: "snap_eligible", period: "2026-01", facts }), program).toMatchObject({ value: "holds" });
      if (program === "us-co-snap") continue;
      const elsewhere = await run("compute", { program, period: "2026-01", facts: { ...facts, household_lives_in_application_state: false } });
      expect([valueOf(elsewhere, "snap_eligible"), valueOf(elsewhere, "snap_benefit"), elsewhere.taken_as_given.full_month], program).toEqual(["not_holds", 0, undefined]);
    }
  });

  it("Colorado: keeps its own answers about the first month, and a date of another month", async () => {
    const program = "us-co-snap";
    const { facts } = answers(program);
    const first = { ...facts, ...FIRST[program].facts };
    // As before this change. From January 16 it is $153 by the rule: the app's
    // month ends a day later than the rule expects.
    for (const [output, value] of [["snap_allotment", 158], ["household_initial_month", "holds"]] as const) {
      expect((await run("lookup_value", { program, output, period: "2026-01", facts: first })).value, output).toBe(value);
      const computed = await run("compute", { program, period: "2026-01", facts: first, extra_outputs: [output] });
      expect([valueOf(computed, "snap_benefit"), valueOf(computed, output), computed.taken_as_given.full_month]).toEqual([298, value, true]);
    }
    const before = await run("compute", { program, period: "2026-01", facts: { ...facts, application_date: "2025-12-16" } });
    expect([valueOf(before, "snap_benefit"), before.taken_as_given.full_month]).toEqual([298, undefined]);
    expect(before.applied.notes.join("\n")).toContain('fact "application_date" targets an auxiliary slot');
  });

  it("Colorado: still asks an age that the amount hangs on, in the same call", async () => {
    // $298 for a child, $0 for an adult of 18 to 59 with four countable months.
    const { applied } = await run("compute", {
      program: "us-co-snap", period: "2026-10",
      facts: { ...answers("us-co-snap").facts, other_gain_or_benefit_payments: 300, household_shelter_costs_incurred: 600, initial_application_month: true, application_date: "2026-10-16" },
      members: [{ facts: { snap_abawd_countable_months_in_three_year_period: 4 } }],
    });
    expect(applied.unstated_ages).toHaveLength(1);
    expect(applied.notes.join("\n")).toMatch(/for member_age 18 to 59 it is snap_benefit 0, .*say the amount depends on their age, and ask their age\./);
  });
});
