/** SNAP's first month, whose share the release doesn't have: no value for it,
 *  and everything else of the same call as it is. The mixed questions are
 *  tested through the chat's own route (paused-answer.test.ts). */
import { describe, expect, it } from "vitest";

import { compiledRules, hostedOnly, restingOn } from "../../scripts/missing-numbers";
import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import lists from "./missing-number-outputs.json";
import { withholdMissing } from "./missing-number";
import { computeProgram as calculate, type Facts, type ShapedOutput, type ShapedResult } from "./request-builder";
import { createTools, type ProvenanceAnnotation } from "./tools";
import { linesFor, withLines } from "./snap-cases";
import { takenAsGiven, type Given } from "./snap-given";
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

it("leaves SNAP's first month as it is where nothing from the engine shows that the household is eligible", () => {
  const program = getProgram("us-ca-snap")!;
  const result = { outputs: [{ name: "snap_benefit", value: 0 }], applied: { notes: [], disclosures: [] }, provenance: {} } as unknown as ShapedResult;
  expect(withholdMissing({ program, facts: { household_initial_month: true } }, result)).toBe(result);
});

it("has no value for Colorado's benefit beside a day of application, unless the call says that it isn't the first month", () => {
  const program = getProgram("us-co-snap")!;
  const result = { outputs: [{ name: "snap_benefit", value: 298 }], applied: { notes: [], disclosures: [] }, provenance: {} } as unknown as ShapedResult;
  const after = (facts: Facts) => withholdMissing({ program, facts }, result).outputs[0].value;
  expect(([{ application_date: "2026-01-16" }, { application_for_initial_month_benefits_day_of_month: 16 }, { application_date: "2026-01-16", initial_application_month: false }, { application_date: "2026-01-01" }] as Facts[]).map(after)).toEqual([null, null, 298, 298]);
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
  async function before(slug: string, facts: Facts, members?: Members, extraOutputs: string[] = []) {
    const options = { program: getProgram(slug)!, period, facts, members, extraOutputs };
    const { provenance: _provenance, stamps: _stamps, ...result } = await calculate(options);
    const amount = result.outputs.find((o) => o.name === "snap_benefit")!.value as number;
    const { sentences, not_asked } = withLines(await linesFor(options), "snap_benefit", amount);
    return {
      ...result,
      taken_as_given: { result: `$${amount}`, facts: takenAsGiven(options), ...(not_asked && { not_asked }), ...(sentences.length > 0 && { sentences }), ...(amount > 0 && !facts.household_initial_month && { full_month: true as const }) },
    };
  }
  const without = ({ sentences: _sentences, full_month: _full_month, ...given }: Given) => given;
  const withheld = (result: Awaited<ReturnType<typeof before>>) => ({
    ...result,
    outputs: result.outputs.map((o) => (o.name === "snap_benefit" ? { ...o, value: null } : o)),
    applied: {
      ...result.applied, disclosures: [...result.applied.disclosures, REASON],
      // The warning on a $0 headline.
      notes: result.applied.notes.filter((note) => !note.startsWith("WARNING: snap_benefit is $0")),
    },
    not_calculated: {
      outputs: ["snap_benefit"], missing_inputs: [SHARE],
      hint: expect.stringMatching(/^snap_benefit has no value for the first month\. .* For a full month's amount, calculate snap_benefit without household_initial_month, and say that it is a full month's\.$/),
    },
    taken_as_given: { ...without(result.taken_as_given), result: "The first month" },
  });
  const snap = async (program: string, facts: Facts, members?: Members, extra_outputs?: string[]) => (await run("compute", { program, facts, members, extra_outputs })).result;

  it.each(STATES)("%s: takes away the $0 of a household that is eligible, and nothing else", async (slug) => {
    for (const income of [0, 900, 1_600]) {
      const facts = { ...answers(slug).facts, ...FLAG, snap_gross_monthly_earned_income: income };
      const live = await before(slug, facts, undefined, ["snap_maximum_allotment"]);
      expect(Object.fromEntries(live.outputs.map((o) => [o.name, o.value])), String(income)).toEqual({ snap_eligible: "holds", snap_benefit: 0, snap_maximum_allotment: 298 });
      expect(await snap(slug, facts, undefined, ["snap_maximum_allotment"]), String(income)).toEqual(withheld(live));
      const { result: looked, provenance } = await run("lookup_value", { program: slug, output: "snap_benefit", facts });
      expect(looked).toMatchObject({ value: null, not_calculated: { outputs: ["snap_benefit"] }, taken_as_given: { result: "The first month" } });
      expect(looked.applied.disclosures).toContain(REASON);
      expect(provenance).toEqual({});
      // The next call is an ordinary one.
      const { household_initial_month: _, ...month } = facts;
      const full = await snap(slug, month);
      expect(full).toEqual(await before(slug, month));
      expect(outputOf(full, "snap_benefit")?.value, String(income)).toBeGreaterThan(0);
    }
  }, 60_000);

  it.each(STATES)("%s: keeps the $0 of one that isn't eligible, and a stated share, $0 too", async (slug) => {
    const facts = { ...answers(slug).facts, ...FLAG };
    for (const [more, value] of [
      [{ snap_gross_monthly_earned_income: 9_000 }, 0], [{ household_lives_in_application_state: false }, 0],
      [{ [SHARE]: 0 }, 0], [{ [SHARE]: "0" }, 0], [{ [SHARE]: 153 }, 153], [{ [SHARE]: "153" }, 153],
    ] as const) {
      const live = await before(slug, { ...facts, ...more });
      expect(live.outputs.find((o) => o.name === "snap_benefit")!.value, JSON.stringify(more)).toBe(value);
      expect(await snap(slug, { ...facts, ...more }), JSON.stringify(more)).toEqual(live);
      const looked = await look(slug, "snap_benefit", { ...facts, ...more });
      expect(looked.value, JSON.stringify(more)).toBe(value);
      expect(looked, JSON.stringify(more)).not.toHaveProperty("not_calculated");
    }
    for (const [output, value] of [["snap_eligible", "holds"], ["snap_maximum_allotment", 298]] as const) {
      const looked = await look(slug, output, facts);
      expect(looked.value, output).toBe(value);
      expect(looked.applied.disclosures, output).not.toContain(REASON);
    }
  }, 60_000);

  it.each(STATES)("%s: takes away the amount before the benefit too, but not where eligibility isn't shown, and takes no other text or sign for a share", async (slug) => {
    const issued = "snap_initial_month_issued_allotment";
    const facts = { ...answers(slug).facts, ...FLAG };
    const both = await snap(slug, facts, undefined, [issued]);
    expect([outputOf(both, "snap_benefit")?.value, outputOf(both, issued)?.value, both.not_calculated!.outputs]).toEqual([null, null, ["snap_benefit", issued]]);
    const elsewhere = { ...facts, household_lives_in_application_state: false };
    expect(await snap(slug, elsewhere, undefined, [issued])).toEqual(await before(slug, elsewhere, undefined, [issued]));
    for (const more of [false, true, "", " ", -5].map((share): Facts => ({ [SHARE]: share }))) {
      expect(outputOf(await snap(slug, { ...facts, ...more }), "snap_benefit")?.value, JSON.stringify(more)).toBeNull();
    }
    for (const more of slug === "us-ca-snap" ? UNREAD : []) expect(JSON.stringify(await snap(slug, { ...facts, ...more })), JSON.stringify(more)).not.toMatch(/"value":\d/);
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
        expect(looked, door).toMatchObject({ value: null, not_calculated: { outputs: [door], missing_inputs: [SHARE] }, taken_as_given: { result: "The first month" } });
        expect(looked.applied.disclosures, door).toContain(REASON);
      }
      const beside = await snap(slug, month, undefined, DOORS[slug]);
      expect(DOORS[slug].map((door) => outputOf(beside, door)?.value)).toEqual(DOORS[slug].map(() => null));
      // The benefit of a full month stands beside them, and the line calls it by its amount.
      const full = month === facts;
      expect([outputOf(beside, "snap_benefit")?.value, beside.taken_as_given]).toEqual([full ? 298 : null, expect.objectContaining({ result: full ? "$298" : "The first month" })]);
    }
  }, 60_000);

  it.each(STATES)("%s: uses a share that is stated for them too, $8 and $0 as well", async (slug) => {
    for (const [share, paid] of [[202, 202], [8, 0], [0, 0]]) {
      const facts = { ...answers(slug).facts, ...FLAG, [SHARE]: share };
      for (const output of ["snap_benefit", "snap_initial_month_issued_allotment"]) {
        const looked = await look(slug, output, facts);
        expect([looked.value, looked.not_calculated], `${output} ${share}`).toEqual([paid, undefined]);
      }
      // Beside the benefit nothing says that the first month can't be calculated, whatever else is asked for.
      const beside = await snap(slug, facts, undefined, DOORS[slug]);
      expect(beside).toEqual(await before(slug, facts, undefined, DOORS[slug]));
      expect([outputOf(beside, "snap_benefit")?.value, outputOf(beside, DOORS[slug][0])?.value]).toEqual([paid, paid]);
      for (const door of DOORS[slug]) expect(await look(slug, door, facts), door).not.toHaveProperty("not_calculated");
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

  it("Colorado: gives no amount for a first month that doesn't start with its first day", async () => {
    const CO = "us-co-snap";
    const [FIRST, DATE, DAY] = ["initial_application_month", "application_date", "application_for_initial_month_benefits_day_of_month"];
    const facts = answers(CO).facts;
    for (const more of [{ [FIRST]: true }, { [FIRST]: true, [DATE]: "2026-01-16" }, { [FIRST]: true, [DAY]: 31 }] as Facts[]) {
      const result = await compute(CO, { ...facts, ...more }, "snap_maximum_allotment", "snap_monthly_allotment");
      expect(values(result.outputs!), JSON.stringify(more)).toEqual({ snap_eligible: "holds", snap_benefit: null, snap_maximum_allotment: 298, snap_monthly_allotment: 298 });
      expect(result).toMatchObject({ not_calculated: { outputs: ["snap_benefit"], missing_inputs: [FIRST] }, taken_as_given: { result: "The first month" } });
      expect(result.applied.disclosures).toContain(REASON);
      expect(result.not_calculated!.hint).toMatch(/^snap_benefit has no value for the first month\. .* calculate snap_benefit without initial_application_month and without a day of application\.$/);
      for (const output of ["snap_benefit", "snap_allotment", "snap_initial_month_prorated_allotment", "snap_initial_month_proration_factor"]) expect(await look(CO, output, { ...facts, ...more }), output).toMatchObject({ value: null, not_calculated: { outputs: [output] } });
    }
    // With a day alone the app asks which month is meant (snap-questions.ts). What is a first month's by its name has no value.
    for (const more of [{ [DATE]: "2026-01-16" }, { [DAY]: 16 }] as Facts[]) {
      for (const output of ["snap_benefit", "snap_allotment"]) expect(await look(CO, output, { ...facts, ...more }), output).toMatchObject({ kind: "fact_missing" });
      expect((await look(CO, "snap_initial_month_prorated_allotment", { ...facts, ...more })).value).toBeNull();
      expect((await look(CO, "snap_monthly_allotment", { ...facts, ...more })).value).toBe(298);
    }
    // Somebody who can't get SNAP has $0 in any month, also in a lookup.
    for (const output of ["snap_benefit", "snap_allotment"]) {
      const args = { program: CO, output, facts: { ...facts, [FIRST]: true }, members: [{ facts: { member_age: 40, member_is_us_citizen: false } }] };
      expect((await run("lookup_value", args)).result, output).toMatchObject({ value: 0 });
    }
    // From the first day on it's the whole month, and so it is if the call says that it isn't the first month.
    for (const more of [{}, { [FIRST]: false }, { [FIRST]: true, [DATE]: "2026-01-01" }, { [FIRST]: true, [DAY]: 1 }, { [FIRST]: false, [DATE]: "2026-01-16" }] as Facts[]) {
      const result = await compute(CO, { ...facts, ...more });
      expect([outputOf(result, "snap_benefit")?.value, result.not_calculated], JSON.stringify(more)).toEqual([298, undefined]);
    }
    // What is a first month's by its name has no value without the day.
    expect((await look(CO, "snap_initial_month_prorated_allotment", facts)).value).toBeNull();
    expect((await look(CO, "snap_allotment", facts)).value).toBe(298);
  }, 60_000);

  it("California: gives the formula's part of the first month only with the full month's amount", async () => {
    const formula = "first_month_allotment_computed_by_reciprocal_table_or_formula";
    const { facts } = answers("us-ca-snap");
    const days = { number_of_days_in_month: 31, application_date_day_of_month: 16 };
    const looked = await look("us-ca-snap", formula, days);
    expect(looked).toMatchObject({ value: null, not_calculated: { outputs: [formula], missing_inputs: [SHARE] }, taken_as_given: { result: "The first month" } });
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

  it.each(STATES)("%s: keeps the note on an age that nobody stated, without the amount that is withheld, and names a mistake in the call", async (slug) => {
    // With four countable months an adult isn't eligible. Only the note says so.
    const members = [{ facts: { snap_abawd_countable_months_in_three_year_period: 4 } }];
    const facts = { ...answers(slug).facts, ...FLAG };
    const live = await before(slug, facts, members);
    expect(live.applied.unstated_ages?.map((entry) => entry.results)).toEqual([[
      { ages: "0 to 15", outputs: { snap_benefit: 0, snap_eligible: "holds" } },
      { ages: "18 to 59", outputs: { snap_benefit: 0, snap_eligible: "not_holds" } },
    ]]);
    const now = withheld(live);
    const amount = ": don't present snap_benefit 0 as their amount";
    expect(live.applied.notes.filter((note) => note.includes(amount))).toHaveLength(1);
    const result = await snap(slug, facts, members);
    expect(result).toEqual({
      ...now,
      applied: {
        ...now.applied,
        unstated_ages: live.applied.unstated_ages!.map(({ results: [young, adult], ...entry }) => ({ ...entry, results: [{ ...young, outputs: { snap_benefit: null, snap_eligible: "holds" } }, adult] })),
        notes: now.applied.notes.map((note) => note.replace(amount, "")),
      },
    });
    expect(result.applied.notes.join("\n")).toContain("If member 1 is an adult, the 0 to 15 result is not theirs. Give the 18 to 59 result, say the amount depends on their age, and ask their age.");
    expect(await snap(slug, facts, [{ facts: { household_initial_month: false } }])).toHaveProperty("kind", "not_member_input");
    expect(await snap(slug, { ...facts, household_initial_month: "yes" })).toHaveProperty("kind", "not_boolean_input");
  });
});
