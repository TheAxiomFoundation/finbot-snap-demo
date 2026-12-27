/** SNAP for the first month: the tools calculate a full month in the same call,
 *  as if the first month hadn't been named, and add one sentence. What the
 *  visitor sees is tested through the chat's own route (paused-answer.test.ts). */
import { describe, expect, it } from "vitest";

import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { fullMonth } from "./first-month";
import type { Facts } from "./request-builder";
import { givenLines } from "./snap-given";
import { tools } from "./tools";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const SENTENCE = "This is the amount for a full month. In the first month it may be less, depending on the day of the application";
const FIRST: Record<string, { facts: Facts; note: string; earned: string }> = {
  "us-ca-snap": { facts: { household_initial_month: true }, note: `${SENTENCE}; Axiom can't calculate that part yet.`, earned: "snap_gross_monthly_earned_income" },
  "us-ny-snap": { facts: { household_initial_month: true }, note: `${SENTENCE}; Axiom can't calculate that part yet.`, earned: "snap_gross_monthly_earned_income" },
  // Colorado's rules have the prorated allotment, though its benefit doesn't read it.
  "us-co-snap": { facts: { initial_application_month: true, application_date: "2026-01-16" }, note: `${SENTENCE}.`, earned: "snap_countable_earned_income" },
};
const slugs = Object.keys(FIRST);
const SHARE = "snap_initial_month_prorated_allotment";

describe("a benefit asked for the first month", () => {
  const asked = (slug: string, facts: Facts, more: object = {}) => ({ program: getProgram(slug)!, period: "2026-01", facts, ...more });

  it.each(slugs)("%s: is calculated without the fact, wherever it stands, and with the sentence", (slug) => {
    const { facts, note } = FIRST[slug];
    const members = [{ facts: { member_age: 30, ...facts }, relations: ["member_of_household"] }, {}];
    for (const more of [{}, { outputsOverride: ["snap_benefit"] }]) {
      expect(fullMonth(asked(slug, { household_size: 2, ...facts }, { members, ...more }))).toEqual({
        options: asked(slug, { household_size: 2 }, { members: [{ facts: { member_age: 30 }, relations: ["member_of_household"] }, { facts: {} }], ...more }), note,
      });
    }
  });

  it("changes nothing else that is asked", () => {
    for (const options of [
      ...slugs.flatMap((slug) => [
        asked(slug, {}), asked(slug, Object.fromEntries(Object.keys(FIRST[slug].facts).slice(0, 1).map((name) => [name, false]))),
        // A judgment, a table value, Colorado's own prorated allotment.
        ...["snap_eligible", "snap_maximum_allotment", "snap_monthly_allotment"].map((name) => asked(slug, FIRST[slug].facts, { outputsOverride: [name] })),
      ]),
      asked("us-ny-snap", { household_initial_month: true, [SHARE]: 153 }), asked("us-ca-snap", { household_initial_month: true, [SHARE]: 153 }),
      asked("us-co-snap", FIRST["us-co-snap"].facts, { outputsOverride: ["snap_allotment"] }),
      asked("us-co-snap", { application_date: "2025-12-16" }), asked("us-ny-tanf", { family_size: 3 }),
    ]) expect(fullMonth(options)).toEqual({ options });
  });

  it("says the sentence once, before what the results took as given", () => {
    const note = FIRST["us-ny-snap"].note;
    expect(givenLines([{ result: "$298", facts: "A", note }, { result: "$298", facts: "A" }])).toBe(`${note}\n\nThis takes as given: A. If one of these is wrong, tell me.`);
    expect(givenLines([{ result: "$298", facts: "A", note }, { result: "$546", facts: "B", note }])).toBe(
      `${note}\n\n$298 takes as given: A.\n\n$546 takes as given: B. If one of these is wrong, tell me.`
    );
  });
});

type Result = Record<string, unknown> & { outputs: Array<{ name: string; value: unknown }>; taken_as_given: { note?: string }; applied: { notes: string[]; unstated_ages?: object[] } };
const run = async (name: "compute" | "lookup_value", args: object) => {
  const { _ms, ...result } = await (tools[name].execute as unknown as (args: object, options: object) => Promise<Result>)(args, { toolCallId: "t", messages: [] });
  expect(typeof _ms).toBe("number");
  return result as Result;
};
const valueOf = (result: Result, name: string) => result.outputs.find((o) => o.name === name)?.value;

describe.skipIf(!hasEngine)("on the real engine", () => {
  it.each(slugs)("%s: gives the full month's result in one call, unchanged but for the sentence", async (program) => {
    const { facts: first, note, earned } = FIRST[program];
    const seen: unknown[] = [];
    // The last two get less than $24, or nothing: the minimum benefit counts in a full month.
    for (const income of [0, 900, 1300, 1600, 2400]) {
      const { facts } = answers(program);
      const full = await run("compute", { program, period: "2026-01", facts: { ...facts, [earned]: income } });
      const result = await run("compute", { program, period: "2026-01", facts: { ...facts, [earned]: income, ...first } });
      const amount = "error" in full ? null : valueOf(full, "snap_benefit");
      seen.push(amount);
      expect(result, String(income)).toEqual(Number(amount) > 0 ? { ...full, taken_as_given: { ...full.taken_as_given, note } } : full);
      const looked = await run("lookup_value", { program, output: "snap_benefit", period: "2026-01", facts: { ...facts, [earned]: income, ...first } });
      if (Number(amount) > 0) expect(looked, String(income)).toMatchObject({ value: amount, taken_as_given: { note } });
    }
    expect(seen[0]).toBe(298);
    expect(seen).toContain(24);
  }, 60_000);

  it("uses a stated share as before", async () => {
    for (const program of ["us-ca-snap", "us-ny-snap"]) {
      const result = await run("compute", { program, period: "2026-01", facts: { ...answers(program).facts, household_initial_month: true, [SHARE]: 153 } });
      expect(valueOf(result, "snap_benefit"), program).toBe(153);
      expect(result.taken_as_given.note, program).toBeUndefined();
    }
  });

  it("keeps a \"not eligible\", the table values and the judgments with the fact", async () => {
    for (const program of slugs) {
      const facts = { ...answers(program).facts, ...FIRST[program].facts };
      expect(await run("lookup_value", { program, output: "snap_maximum_allotment", period: "2026-01", facts }), program).toMatchObject({ value: 298 });
      expect(await run("lookup_value", { program, output: "snap_eligible", period: "2026-01", facts }), program).toMatchObject({ value: "holds" });
      if (program === "us-co-snap") continue;
      const elsewhere = await run("compute", { program, period: "2026-01", facts: { ...facts, household_lives_in_application_state: false } });
      expect([valueOf(elsewhere, "snap_eligible"), valueOf(elsewhere, "snap_benefit"), elsewhere.taken_as_given.note], program).toEqual(["not_holds", 0, undefined]);
    }
  });

  it("Colorado: keeps its own answers about the first month, and a date of another month", async () => {
    const program = "us-co-snap";
    const { facts } = answers(program);
    const first = { ...facts, ...FIRST[program].facts };
    // From January 16: 16 of 31 days of $298.
    for (const [output, value] of [["snap_allotment", 153], ["household_initial_month", "holds"]] as const) {
      expect(await run("lookup_value", { program, output, period: "2026-01", facts: first }), output).toMatchObject({ value });
      const computed = await run("compute", { program, period: "2026-01", facts: first, extra_outputs: [output] });
      expect([valueOf(computed, "snap_benefit"), valueOf(computed, output), computed.taken_as_given.note]).toEqual([298, value, FIRST[program].note]);
    }
    const before = await run("compute", { program, period: "2026-01", facts: { ...facts, application_date: "2025-12-16" } });
    expect([valueOf(before, "snap_benefit"), before.taken_as_given.note]).toEqual([298, undefined]);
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
