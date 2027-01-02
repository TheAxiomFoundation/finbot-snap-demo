/** SNAP's first month, whose share the release doesn't have: a call about it
 *  gets the full month's amount, and what is about the first month by its name
 *  has no value. The mixed questions are tested through the chat's own route
 *  (paused-answer.test.ts). */
import { describe, expect, it } from "vitest";

import { compiledRules, hostedOnly, restingOn } from "../../scripts/missing-numbers";
import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import lists from "./missing-number-outputs.json";
import { forFullMonth, fullMonthNotice } from "./missing-number";
import { computeProgram as calculate, type Facts, type ShapedOutput } from "./request-builder";
import { createTools, type ProvenanceAnnotation } from "./tools";
import { linesFor, withLines } from "./snap-cases";
import { takenAsGiven } from "./snap-given";
import { CANNOT_TELL } from "./snap-members";
import { ZERO_NEW_YORK } from "./snap-needs";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
type Result = Record<string, unknown> & {
  outputs?: ShapedOutput[]; value?: unknown; error?: string;
  not_calculated?: { outputs: string[]; missing_inputs: string[]; hint: string }; applied: { notes: string[]; disclosures: string[] };
};
const period = "2026-01";
/** A tool's result with the provenance that went out beside it. */
async function run(name: "compute" | "lookup_value", args: object) {
  const sent: ProvenanceAnnotation[] = [];
  const tools = createTools((event) => sent.push(event));
  const { _ms, ...result } = await (tools[name].execute as unknown as (args: object, options: object) => Promise<Result>)({ period, ...args }, { toolCallId: "t", messages: [] });
  expect(typeof _ms).toBe("number");
  return { result: result as Result, provenance: Object.assign({}, ...sent.map((event) => event.provenance)) as Record<string, unknown> };
}
const compute = async (program: string, facts: Facts, ...extra_outputs: string[]) => (await run("compute", { program, facts, extra_outputs })).result;
const look = async (program: string, output: string, facts: Facts = {}) => (await run("lookup_value", { program, output, facts })).result;
const values = (outputs: ShapedOutput[]) => Object.fromEntries(outputs.map((o) => [o.name, o.value]));
const outputOf = (result: Result, name: string) => result.outputs?.find((o) => o.name === name);
it("names inputs that the rules have and that stand at 0", () => {
  for (const [slug, inputs] of Object.entries(lists)) {
    const slots = Object.values(getProgram(slug)!.inputs).flat();
    for (const [input, outputs] of Object.entries(inputs)) {
      expect(slots.find((slot) => slot.name === input)?.default, `${slug} ${input}`).toBe(0);
      expect(outputs.length, `${slug} ${input}`).toBeGreaterThan(0);
    }
  }
});

it("takes a call about SNAP for one on a full month, and says whether it named the first one", () => {
  const month = (slug: string, facts: Facts) => { const { options, named } = forFullMonth({ program: getProgram(slug)!, facts: { household_size: 2, ...facts } }); return [options.facts, named]; };
  const [CA, CO, NY, FLAG, FIRST] = ["us-ca-snap", "us-co-snap", "us-ny-snap", "household_initial_month", "initial_application_month"];
  for (const [slug, facts] of [
    [CA, { [FLAG]: true }], [NY, { [FLAG]: true }], [CO, { [FIRST]: true }], [CO, { application_date: "2026-01-16" }],
    [CO, { application_for_initial_month_benefits_day_of_month: 1 }], [CO, { [FIRST]: false, application_date: "2026-01-16" }],
  ] as Array<[string, Facts]>) expect(month(slug, facts), JSON.stringify(facts)).toEqual([{ household_size: 2 }, true]);
  for (const [slug, facts] of [[CA, { [FLAG]: false }], [CO, { [FIRST]: false }], [NY, {}]] as Array<[string, Facts]>) expect(month(slug, facts), JSON.stringify(facts)).toEqual([{ household_size: 2, ...facts }, false]);
  // California's amount doesn't read the day, and a formula for the first month does.
  expect(month(CA, { [FLAG]: false, application_date_day_of_month: 16 })).toEqual([{ household_size: 2, application_date_day_of_month: 16 }, true]);
  // A share that somebody states goes too.
  for (const slug of [CA, NY]) for (const own of [{ [FLAG]: true }, {}]) expect(month(slug, { ...own, snap_initial_month_prorated_allotment: 105 })).toEqual([{ household_size: 2 }, true]);
  // Whether it's the first month goes by what the call says, where nothing else is asked for.
  const looked = (...outputsOverride: string[]) => forFullMonth({ program: getProgram(CO)!, facts: { [FIRST]: true }, outputsOverride }).options.facts;
  expect([looked(FLAG), looked("snap_initial_month_proration_applies"), looked("snap_benefit"), looked(FLAG, "snap_benefit")]).toEqual([{ [FIRST]: true }, { [FIRST]: true }, {}, {}]);
  expect(month("us-fiit", { [FLAG]: true })).toEqual([{ household_size: 2, [FLAG]: true }, false]);
});

describe.skipIf(!hasEngine)("on the compiled rules", () => {
  // With the hosted engine alone there are no compiled rules to read.
  it.skipIf(hostedOnly(Object.keys(lists)))("lists exactly the outputs that rest on each number", () => {
    for (const [slug, inputs] of Object.entries(lists)) {
      for (const [input, outputs] of Object.entries(inputs)) expect(outputs, `${slug} ${input}`).toEqual(restingOn(compiledRules(slug), input));
    }
  });

});

describe.skipIf(!hasEngine)("SNAP for the first month, on the compiled rules", () => {
  const FLAG = { household_initial_month: true };
  const SHARE = "snap_initial_month_prorated_allotment";
  /** California's inputs on the first month that its benefit doesn't read: they don't change what is said. */
  const UNREAD: Facts[] = [
    { zero_benefit_level_due_to_proration: true }, { household_not_entitled_to_benefits_in_initial_month_under_section_63_503_324: true },
    { household_entitled_to_benefits_for_initial_month: false }, { determined_prorated_allotment: 0 },
    { first_month_benefits_are_computed_using_handbook_section_63_1101_reciprocal_table: true, first_month_allotment_from_handbook_section_63_1101_reciprocal_table: 0 },
    { household_denied_for_month_of_application_due_to_ineligibility: true },
  ];
  const REASON = "Axiom can't calculate the part of the first month yet.";
  const STATES = ["us-ca-snap", "us-ny-snap"];
  type Members = Array<{ facts: Facts }>;
  /** What the tools gave before: the request builder's own result. */
  async function before(slug: string, facts: Facts, members?: Members, extraOutputs: string[] = [], named = false) {
    const options = { program: getProgram(slug)!, period, facts, members, extraOutputs };
    const { provenance: _provenance, stamps: _stamps, ...result } = await calculate(options);
    const amount = result.outputs.find((o) => o.name === "snap_benefit")!.value as number;
    const { sentences, not_asked } = withLines(await linesFor(options), "snap_benefit", amount);
    return {
      ...result,
      taken_as_given: { result: `$${amount}`, facts: takenAsGiven(options), ...(not_asked && { not_asked }), ...(sentences.length > 0 && { sentences }), ...(amount > 0 && !facts.household_initial_month && { full_month: fullMonthNotice(slug, named) }) },
    };
  }
  const snap = async (program: string, facts: Facts, members?: Members, extra_outputs?: string[]) => (await run("compute", { program, facts, members, extra_outputs })).result;

  it.each(STATES)("%s: gives a call about the first month the full month's amount, with a word on the month", async (slug) => {
    for (const [income, amount] of [[0, 298], [900, 144], [1_600, 24]]) {
      const month = { ...answers(slug).facts, snap_gross_monthly_earned_income: income };
      const facts = { ...month, ...FLAG };
      const result = await snap(slug, facts, undefined, ["snap_maximum_allotment"]);
      expect(values(result.outputs!), String(income)).toMatchObject({ snap_eligible: "holds", snap_benefit: amount, snap_maximum_allotment: 298 });
      expect(result, String(income)).toEqual(await before(slug, month, undefined, ["snap_maximum_allotment"], true));
      expect((result.taken_as_given as { full_month: string }).full_month).toBe(fullMonthNotice(slug, true));
      const { result: looked, provenance } = await run("lookup_value", { program: slug, output: "snap_benefit", facts });
      expect(looked).toMatchObject({ value: amount, taken_as_given: { result: `$${amount}`, full_month: fullMonthNotice(slug, true) } });
      expect(looked).not.toHaveProperty("not_calculated");
      expect(Object.keys(provenance)).toContain("snap_benefit");
      // The next call is an ordinary one.
      expect(await snap(slug, month)).toEqual(await before(slug, month));
    }
  }, 60_000);

  it.each(STATES)("%s: keeps the $0 of one that isn't eligible, and gives the full month's amount beside a stated share", async (slug) => {
    const facts = { ...answers(slug).facts, ...FLAG };
    for (const more of [{ snap_gross_monthly_earned_income: 9_000 }, { household_lives_in_application_state: false }] as Facts[]) expect(outputOf(await snap(slug, { ...facts, ...more }), "snap_benefit")?.value, JSON.stringify(more)).toBe(0);
    const month = await before(slug, answers(slug).facts, undefined, undefined, true);
    for (const [share, flag] of [[0, FLAG], ["153", FLAG], [8, {}]] as const) {
      const stated = { ...answers(slug).facts, ...flag, [SHARE]: share };
      expect(await snap(slug, stated), JSON.stringify(stated)).toEqual(month);
      const looked = await look(slug, "snap_benefit", stated);
      expect(looked, JSON.stringify(stated)).toMatchObject({ value: 298, taken_as_given: { full_month: fullMonthNotice(slug, true) } });
      expect(looked, JSON.stringify(stated)).not.toHaveProperty("not_calculated");
    }
    for (const [output, value] of [["snap_eligible", "holds"], ["snap_maximum_allotment", 298]] as const) {
      const looked = await look(slug, output, facts);
      expect(looked.value, output).toBe(value);
      expect(looked.applied.disclosures, output).not.toContain(REASON);
    }
  }, 60_000);

  it.each(STATES)("%s: has no value for the amount on the way to the benefit, and takes no other text or sign for a share", async (slug) => {
    const issued = "snap_initial_month_issued_allotment";
    const facts = { ...answers(slug).facts, ...FLAG };
    const both = await snap(slug, facts, undefined, [issued]);
    expect([outputOf(both, "snap_benefit")?.value, outputOf(both, issued)?.value, both.not_calculated!.outputs]).toEqual([298, null, [issued]]);
    for (const more of [false, true, "", " ", -5].map((share): Facts => ({ [SHARE]: share }))) {
      expect(outputOf(await snap(slug, { ...facts, ...more }, undefined, [issued]), issued)?.value, JSON.stringify(more)).toBeNull();
    }
    for (const more of slug === "us-ca-snap" ? UNREAD : []) expect([298, undefined], JSON.stringify(more)).toContain(outputOf(await snap(slug, { ...facts, ...more }), "snap_benefit")?.value);
  });

  /** The amounts on the way to the benefit that can be asked for by themselves. */
  const DOORS: Record<string, string[]> = {
    "us-ny-snap": ["snap_initial_month_issued_allotment", "initial_month_benefit_level"],
    "us-ca-snap": ["snap_initial_month_issued_allotment", "prorated_allotment_rounded_down_to_whole_dollar", "monthly_issuance_after_minimum_prorated_allotment_rule"],
  };

  it.each(STATES)("%s: gives no $0 for the first month's other amounts either, looked up or beside the benefit", async (slug) => {
    const { facts } = answers(slug);
    for (const month of [{ ...facts, ...FLAG }, facts] as Facts[]) {
      for (const door of DOORS[slug]) {
        expect((await calculate({ program: getProgram(slug)!, period, facts: month, outputsOverride: [door] })).outputs.find((o) => o.name === door)!.value, door).toBe(0);
        const looked = await look(slug, door, month);
        expect(looked, door).toMatchObject({ value: null, not_calculated: { outputs: [door], missing_inputs: [SHARE] } });
        expect(looked.applied.disclosures, door).toContain(REASON);
      }
      const beside = await snap(slug, month, undefined, DOORS[slug]);
      expect(DOORS[slug].map((door) => outputOf(beside, door)?.value)).toEqual(DOORS[slug].map(() => null));
      // The benefit of a full month stands beside them, and the line calls it by its amount.
      expect([outputOf(beside, "snap_benefit")?.value, beside.taken_as_given]).toEqual([298, expect.objectContaining({ result: "$298" })]);
    }
  }, 60_000);

  it.each(STATES)("%s: has no value for them with a stated share either, and takes what else they rest on", async (slug) => {
    for (const share of [202, 8, 0]) {
      const facts = { ...answers(slug).facts, ...FLAG, [SHARE]: share };
      const beside = await snap(slug, facts, undefined, DOORS[slug]);
      expect([outputOf(beside, "snap_benefit")?.value, ...DOORS[slug].map((door) => outputOf(beside, door)?.value)]).toEqual([298, ...DOORS[slug].map(() => null)]);
      for (const door of DOORS[slug]) expect(await look(slug, door, facts), door).toMatchObject({ value: null, not_calculated: { outputs: [door] } });
    }
    if (slug === "us-ca-snap") {
      for (const [stated, rounded, paid] of [[202.7, 202, 202], [8, 8, 0], [0, 0, 0]]) {
        const facts = { ...answers(slug).facts, ...FLAG, determined_prorated_allotment: stated };
        expect([(await look(slug, DOORS[slug][1], facts)).value, (await look(slug, DOORS[slug][2], facts)).value]).toEqual([rounded, paid]);
      }
    } else {
      // New York's own figure stays at $0 with the numbers alone, so it has none.
      const numbers = { ...answers(slug).facts, ...FLAG, first_full_month_benefit_level: 298, proration_factor_from_application_day_to_end_of_initial_month: 0.5 };
      expect((await look(slug, "initial_month_benefit_level", numbers)).value).toBeNull();
      const certified = { household_certified_for_participation_in_food_stamp_program: true, household_was_not_certified_for_participation_during_prior_period: true };
      expect((await look(slug, "initial_month_benefit_level", { ...numbers, ...certified })).value).toBe(149);
    }
  }, 60_000);

  it("Colorado: has no value for what is about the first month by its name", async () => {
    const CO = "us-co-snap";
    const [FIRST, DATE, DAY] = ["initial_application_month", "application_date", "application_for_initial_month_benefits_day_of_month"];
    const facts = answers(CO).facts;
    for (const more of [{}, { [FIRST]: true }, { [DATE]: "2026-01-16" }, { [FIRST]: true, [DAY]: 1 }] as Facts[]) {
      const result = await compute(CO, { ...facts, ...more }, "snap_maximum_allotment", "snap_initial_month_prorated_allotment");
      expect(values(result.outputs!), JSON.stringify(more)).toMatchObject({ snap_eligible: "holds", snap_benefit: 298, snap_maximum_allotment: 298, snap_initial_month_prorated_allotment: null });
      expect(result.applied.disclosures).toContain(REASON);
      for (const output of ["snap_initial_month_prorated_allotment", "snap_initial_month_proration_factor"]) expect(await look(CO, output, { ...facts, ...more }), output).toMatchObject({ value: null, not_calculated: { outputs: [output] } });
      for (const output of ["snap_benefit", "snap_allotment", "snap_monthly_allotment"]) expect((await look(CO, output, { ...facts, ...more })).value, output).toBe(298);
    }
    // Whether it's the first month goes by the call's own word, and beside the amount of a full month it has no value.
    for (const output of ["household_initial_month", "snap_initial_month_proration_applies"]) {
      expect((await look(CO, output, { ...facts, [FIRST]: true, [DATE]: "2026-01-16" })).value, output).toBe("holds");
      expect((await look(CO, output, { ...facts, [FIRST]: false })).value, output).toBe("not_holds");
      expect(await look(CO, output, facts), output).toMatchObject({ value: null, not_calculated: { outputs: [output] } });
      expect(outputOf(await compute(CO, { ...facts, [FIRST]: true, [DATE]: "2026-01-16" }, output), output)?.value, output).toBeNull();
    }
    // Somebody who can't get SNAP has $0 in any month, also in a lookup.
    for (const output of ["snap_benefit", "snap_allotment"]) {
      const args = { program: CO, output, facts: { ...facts, [FIRST]: true }, members: [{ facts: { member_age: 40, member_is_us_citizen: false } }] };
      expect((await run("lookup_value", args)).result, output).toMatchObject({ value: 0 });
    }
  }, 60_000);

  it("California: gives the formula's part of the first month only with the full month's amount", async () => {
    const formula = "first_month_allotment_computed_by_reciprocal_table_or_formula";
    const { facts } = answers("us-ca-snap");
    const days = { number_of_days_in_month: 31, application_date_day_of_month: 16 };
    const looked = await look("us-ca-snap", formula, days);
    expect(looked).toMatchObject({ value: null, not_calculated: { outputs: [formula], missing_inputs: [SHARE] } });
    expect(looked.applied.disclosures).toContain(REASON);
    const beside = await snap("us-ca-snap", { ...facts, ...days }, undefined, [formula]);
    expect([outputOf(beside, formula)?.value, outputOf(beside, "snap_benefit")?.value]).toEqual([null, 298]);
    for (const [stated, value] of [[298, 153.8], [0, 0]]) {
      const result = await look("us-ca-snap", formula, { ...days, full_month_benefits: stated });
      expect(result.value, String(stated)).toBeCloseTo(value, 1);
      expect(result.taken_as_given).not.toHaveProperty("full_month");
      expect(result, String(stated)).not.toHaveProperty("not_calculated");
    }
  }, 60_000);

  it.each(STATES)("%s: keeps the right $0 of a full month, with the first month unstated or answered no", async (slug) => {
    // An older household with too much income for an amount. New York calls it eligible, California denies it.
    const facts = { ...answers(slug).facts, household_size: 3, snap_member_is_elderly_or_disabled: true, snap_total_monthly_unearned_income: 2_900 };
    for (const month of [facts, { ...facts, household_initial_month: false }] as Facts[]) {
      const live = await before(slug, month);
      expect(values(live.outputs)).toEqual({ snap_eligible: slug === "us-ny-snap" ? "holds" : "not_holds", snap_benefit: 0 });
      const { extra_outputs_errors, extra_outputs_note: _note, citations, ...result } = (await snap(slug, month)) as Result & { extra_outputs_errors?: unknown; extra_outputs_note?: string; citations: object[] };
      // In New York the amount goes out without a word on who counts as eligible (snap-needs.ts).
      expect(extra_outputs_errors).toEqual(slug === "us-ny-snap" ? [expect.objectContaining({ name: "snap_eligible", error: ZERO_NEW_YORK })] : undefined);
      const { citations: sources, ...rest } = live;
      expect(result).toEqual({ ...rest, outputs: live.outputs.filter((o) => slug !== "us-ny-snap" || o.name !== "snap_eligible") });
      expect(sources).toEqual(expect.arrayContaining(citations));
      expect(result.taken_as_given).toMatchObject({ result: "$0" });
      expect(result.applied.disclosures).not.toContain(REASON);
      const looked = await look(slug, "snap_benefit", month);
      expect([looked.value, looked.not_calculated, looked.taken_as_given]).toEqual([0, undefined, expect.objectContaining({ result: "$0" })]);
    }
  }, 60_000);

  it("California: beside an input on the first month that reaches no result there is a warning on it, or no SNAP result", async () => {
    const slug = "us-ca-snap";
    for (const unread of UNREAD) {
      const facts = { ...answers(slug).facts, ...FLAG, ...unread };
      for (const result of [await snap(slug, facts), await look(slug, "snap_benefit", facts), await look(slug, "snap_maximum_allotment", facts)]) {
        // A fact that nobody has judged harmless leaves no result to warn beside.
        if ("error" in result) {
          expect(result.error).toBe(CANNOT_TELL);
          continue;
        }
        for (const name of Object.keys(unread)) expect(result.applied.notes.filter((note) => note.startsWith(`WARNING: fact "${name}"`)), name).toHaveLength(1);
      }
    }
  }, 60_000);

  it.each(STATES)("%s: names a mistake in the call", async (slug) => {
    const facts = { ...answers(slug).facts, ...FLAG };
    expect(await snap(slug, facts, [{ facts: { household_initial_month: false } }])).toHaveProperty("kind", "not_member_input");
    expect(await snap(slug, { ...facts, household_initial_month: "yes" })).toHaveProperty("kind", "not_boolean_input");
  });
});
