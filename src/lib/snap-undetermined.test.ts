import { beforeEach, describe, expect, it, vi } from "vitest";

import { byHousehold, mockRun, passing } from "../../scripts/mock-engine";
import { answers, engineAvailable, numericOutput, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { EngineError, runCompiled } from "./engine";
import { buildSystemPrompt } from "./prompts";
import { computeProgram, type Facts, type ShapedResult } from "./request-builder";
import { MEMBER_FACTS } from "./snap-member-facts";
import { NOT_CHECKED } from "./snap-members";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => {
  const engine = await importOriginal<typeof import("./engine")>();
  return { ...engine, runCompiled: vi.fn(engine.runCompiled) };
});
const { runCompiled: runEngine } = await vi.importActual<typeof import("./engine")>("./engine");

const onProvenance = vi.fn();
const tools = createTools(onProvenance);
const context = { toolCallId: "snap-undetermined-test", messages: [] };
type Result = Record<string, unknown>;
const call = (program: string, facts: Facts, members?: Facts[]) => {
  const given = answers(program);
  return {
    program, period: SNAP_TEST_PERIOD,
    facts: { ...given.facts, household_size: members?.length ?? 3, ...facts }, members: members?.map((m) => ({ facts: m })),
  };
};
const compute = async (...args: Parameters<typeof call>) => (await tools.compute.execute!(call(...args), context)) as Result;
const lookup = async (output: string, ...args: Parameters<typeof call>) => (await tools.lookup_value.execute!({ ...call(...args), output }, context)) as Result;

const COLORADO = "us-co-snap";
const refusal = { error: UNDETERMINED[COLORADO], kind: "snap_not_determined", program: COLORADO, hint: expect.any(String) };
async function withheld(facts: Facts, members?: Facts[], error = refusal.error) {
  onProvenance.mockClear();
  for (const { _ms, ...result } of [
    await compute(COLORADO, facts, members),
    await lookup("snap_eligible", COLORADO, facts, members),
    await lookup("snap_benefit", COLORADO, facts, members),
    await lookup("snap_net_income", COLORADO, facts, members),
  ]) expect(result, JSON.stringify([facts, members])).toEqual({ ...refusal, error });
  expect(onProvenance).not.toHaveBeenCalled();
}
const MONTHS = "snap_abawd_countable_months_in_three_year_period";
const GREEN_CARD = "member_is_lawful_permanent_resident";
const UNFIT = "member_physically_or_mentally_unfit_for_employment";
const CERTIFIED = "member_medically_certified_physically_or_mentally_unfit_for_employment";
const IMMIGRANT = { member_is_us_citizen: false, [GREEN_CARD]: true };
const NO_WAIT = ["member_is_refugee", "member_is_asylee", "member_has_deportation_or_removal_withheld"];
const FLAG = "snap_member_is_elderly_or_disabled";
const HOURS = ["member_weekly_work_hours", "student_paid_employment_hours_per_week", "student_self_employment_hours_per_week"];
const EARLIER = { member_has_eligibility_based_on_earlier_less_rigorous_alien_status: true, member_subsequently_adjusted_to_more_limited_alien_status: true };
/** One person's facts, what the sentence names, and the facts that together would turn the answer. */
const OPEN: Array<[Facts, string, Facts, "holds" | "not_holds"]> = [
  ...NO_WAIT.map((status): (typeof OPEN)[number] => [{ member_age: 30, ...IMMIGRANT, [status]: true }, "people with a green card who came as refugees, got asylum or had deportation withheld", EARLIER, "holds"]),
  [{ member_age: 14, ...IMMIGRANT, member_is_under_age_eighteen: false }, "children with a green card", { member_is_under_age_eighteen: true }, "holds"],
  ...[UNFIT, "member_receives_blindness_or_disability_benefits", FLAG].map((ill): (typeof OPEN)[number] => [{ member_age: 40, [ill]: true, [MONTHS]: 5 }, "people who are disabled or too ill to work", { [CERTIFIED]: true }, "holds"]),
  // From 60 to 64 the time limit still applies, and the flag may mean the age or a disability.
  ...[60, 64].map((member_age): (typeof OPEN)[number] => [{ member_age, [FLAG]: true, [MONTHS]: 5 }, "people who are disabled or too ill to work", { [CERTIFIED]: true }, "holds"]),
  // One no leaves the others open.
  ...[UNFIT, CERTIFIED].map((no): (typeof OPEN)[number] => [{ member_age: 62, [FLAG]: true, [MONTHS]: 5, [no]: false }, "people who are disabled or too ill to work", { [CERTIFIED]: true }, "holds"]),
  ...HOURS.map((hours): (typeof OPEN)[number] => [{ member_age: 40, [hours]: 25, member_abawd_monthly_work_hours: true, [MONTHS]: 5 }, "adults who work 20 hours a week", { member_abawd_weekly_work_hours: 20 }, "holds"]),
  // Two numbers that don't fit together.
  [{ member_age: 40, [HOURS[0]]: 5, [HOURS[1]]: 25, [MONTHS]: 5 }, "adults who work 20 hours a week", { member_abawd_weekly_work_hours: 20 }, "holds"],
  [{ member_age: 40, [HOURS[0]]: 24, member_abawd_weekly_work_hours: true, [MONTHS]: 5 }, "adults who work 20 hours a week", { member_abawd_weekly_work_hours: 20 }, "holds"],
  ...([{ member_age: 40 }, { member_age: 62, [FLAG]: true }] as Facts[]).map((person): (typeof OPEN)[number] => [{ ...person, [MONTHS]: 3 }, "the three months that adults can get without 20 hours of work a week or an exemption", { [MONTHS]: 4 }, "not_holds"]),
];
const notEligible = mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule)));

beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
  onProvenance.mockClear();
});

const WEEKLY_PAY = "How much does this person earn in a week, before taxes and payroll deductions? If it varies, an average week is enough.";
const HOURS_OF_WORK = "How many hours a week does this person work, and is that in a job or in a business of their own? If it varies, say how many hours it is in the whole month.";

describe("Colorado SNAP without a $0 or \"not eligible\"", () => {
  it("withholds the result, and every looked-up one, unless the household qualifies", async () => {
    vi.mocked(runCompiled).mockImplementation(notEligible);
    await withheld({});
    await withheld({}, [{}, {}, {}]);
    await withheld({ household_size: 1 });
    // Eligible, but for $0.
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      const response = await mockRun()(slug, request);
      request.queries.forEach((query, i) => {
        const key = query.outputs.find((o) => /(^|#)snap_benefit$/.test(o));
        if (key) response.results[i].outputs[key] = { kind: "scalar", name: "snap_benefit", id: key, dtype: "decimal", value: { kind: "decimal", value: "0" } };
      });
      return response;
    });
    await withheld({});
    // The check itself failed, or gave no answer.
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      if (request.queries.some((q) => q.outputs.some((o) => o.endsWith("#snap_eligible")))) throw new EngineError("axiom-engine 500");
      return mockRun()(slug, request);
    });
    expect(await lookup("snap_net_income", COLORADO, {})).toMatchObject({ kind: "snap_not_determined", error: NOT_CHECKED });
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? undefined : passing(rule))));
    await withheld({}, undefined, NOT_CHECKED);
  }, 60_000);

  it("gives everything else as before", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun());
    expect(await compute(COLORADO, {})).toMatchObject({ primary_output: "snap_benefit" });
    vi.mocked(runCompiled).mockImplementation(notEligible);
    // Table values, a rule about the person, and the other States.
    for (const output of ["snap_maximum_allotment", "co_snap_expanded_categorical_gross_income_limit", "snap_member_citizenship_or_alien_status_eligible"]) {
      expect(await lookup(output, COLORADO, {})).toMatchObject({ name: output });
    }
    for (const slug of ["us-ca-snap", "us-ny-snap"]) {
      expect(await compute(slug, {}), slug).toMatchObject({ primary_output: "snap_benefit" });
      expect(await lookup("snap_eligible", slug, {}), slug).toMatchObject({ value: "not_holds" });
    }
    // Somebody who lives alone and fails a rule about the person.
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" || /citizenship/.test(rule) ? "not_holds" : passing(rule))));
    expect(await compute(COLORADO, { household_size: 1 })).toMatchObject({ primary_output: "snap_benefit" });
  }, 60_000);

  it("withholds every result where one person's case is open, and calculates nothing more for anybody else", async () => {
    // The answer turns only when the engine reads all of these facts, and so does
    // the rule on the person's status or, for the others, the one on work.
    const turnedBy = (facts: Facts, outcome: "holds" | "not_holds") => {
      const rule = Object.keys(facts).some((name) => /alien|eighteen/.test(name)) ? "snap_member_citizenship_or_alien_status_eligible" : "snap_member_work_requirement_eligible";
      vi.mocked(runCompiled).mockImplementation(byHousehold(async (slug, request) => {
        const reads = Object.entries(facts).every(([name, value]) => request.dataset.inputs.some((i) => i.name.endsWith(`#input.${name}`) && String(i.value.value) === String(value)));
        const eligible = reads ? outcome : outcome === "holds" ? "not_holds" : "holds";
        return mockRun((asked) => (asked === "snap_eligible" || asked === rule ? eligible : passing(asked)))(slug, request);
      }));
      return rule;
    };
    for (const [person, about, facts, outcome] of OPEN) {
      const rule = turnedBy(facts, outcome);
      for (const slug of ["us-ca-snap", "us-ny-snap", COLORADO]) {
        const open = { error: `Axiom can't tell yet whether this person can get SNAP: its rules on ${about} aren't complete. Your State's SNAP office can tell you.`, kind: "snap_not_determined", program: slug, hint: expect.any(String) };
        onProvenance.mockClear();
        for (const { _ms, ...result } of [
          await compute(slug, {}, [person]), await compute(slug, { household_size: 1, ...person }), await lookup("snap_benefit", slug, {}, [person]),
          await lookup("snap_net_income", slug, {}, [person]),
        ]) expect(result, `${slug} ${about}`).toEqual(open);
        expect(onProvenance).not.toHaveBeenCalled();
        // A rule about the person is open only if it turns itself.
        const citizenship = await lookup("snap_member_citizenship_or_alien_status_eligible", slug, {}, [person]);
        expect(citizenship, `${slug} ${about}`).toMatchObject(/citizenship/.test(rule) ? open : { value: "holds" });
        expect(await lookup("snap_maximum_allotment", slug, {}, [person])).toMatchObject({ name: "snap_maximum_allotment" });
      }
    }
    turnedBy({ member_is_under_age_eighteen: true }, "holds");
    expect((await compute("us-ca-snap", {}, [{ member_age: 10, ...IMMIGRANT, member_is_refugee: true, member_is_under_age_eighteen: false }])).error).toBe("Axiom can't tell yet whether this person can get SNAP: its rules for this case aren't complete. Your State's SNAP office can tell you.");
    const engineCalls = async (person: Facts, facts: Facts = {}) => {
      vi.mocked(runCompiled).mockReset();
      vi.mocked(runCompiled).mockImplementation(mockRun());
      // This engine gives no income, so beside one that is stated the limits can't be compared, and nothing is given.
      expect(await compute("us-ca-snap", facts, [person])).toMatchObject(Object.keys(facts).length > 0 ? { error: NOT_CHECKED } : { primary_output: "snap_benefit" });
      return vi.mocked(runCompiled).mock.calls.length;
    };
    // A refusal doesn't wait for the runs that it doesn't need: the last one's end with the first call here.
    await engineCalls({ member_age: 40 });
    const before = await engineCalls({ member_age: 40 });
    const settled: Facts[] = [{ member_age: 40, [MONTHS]: 2 }, { member_age: 40, ...IMMIGRANT }, ...NO_WAIT.map((status) => ({ member_age: 40, member_is_us_citizen: false, [status]: true }))];
    for (const person of settled) expect(await engineCalls(person), JSON.stringify(person)).toBe(before);
    // With an income there's one more, for the State's cents (snap-rounding.ts), whoever it is.
    const earning = { snap_gross_monthly_earned_income: 943 };
    expect(await engineCalls({ member_age: 40, [MONTHS]: 3 }, earning)).toBe(await engineCalls({ member_age: 40 }, earning));
  }, 60_000);

  it.each([0, 145])("asks when only $%i a week from the business changes eligibility", async (pay) => {
    vi.mocked(runCompiled).mockImplementation(byHousehold(async (slug, request) => {
      const reads = (name: string, value: number) => request.dataset.inputs.some((i) => i.name.endsWith(`#input.${name}`) && Number(i.value.value) === value);
      const atPay = reads("student_self_employment_weekly_earnings", pay) && reads("federal_minimum_wage", 7.25) && reads("student_self_employment_hours_per_week", 20);
      const eligible = atPay === (pay === 145) ? "holds" : "not_holds";
      return mockRun((name) => name === "snap_eligible" ? eligible : passing(name))(slug, request);
    }));
    const student = { member_age: 21, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, student_self_employment_hours_per_week: 20 };
    expect(await compute("us-ny-snap", {}, [student])).toMatchObject({ kind: "fact_missing", error: "How much does this person really earn in a week from the business, after its costs? If that varies, say how much it is in the whole month." });
  }, 60_000);

  it("gives no answer where a person's case is open and the comparison fails", async () => {
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      if (request.queries.some((q) => q.outputs.some((o) => o.endsWith("#snap_eligible")))) throw new EngineError("axiom-engine 500");
      return mockRun()(slug, request);
    });
    expect(await lookup("snap_net_income", "us-ca-snap", {}, [{ member_age: 40, ...IMMIGRANT, member_is_refugee: true }])).toMatchObject({ kind: "snap_not_determined" });
    expect(await lookup("snap_net_income", "us-ca-snap", {}, [{ member_age: 40 }])).toMatchObject({ name: "snap_net_income" });
  }, 60_000);

  it("the model is told to say no more than that", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("kind: snap_not_determined");
    expect(prompt).toContain("In California, Colorado and New York the same kind comes for somebody who lives alone, where the rules leave that person's case open");
    expect(prompt).not.toMatch(/Where Axiom can't apply a state's broad-based categorical eligibility/);
  });
});

describe.skipIf(!engineAvailable())("on the real engine", () => {
  beforeEach(() => {
    vi.mocked(runCompiled).mockImplementation(runEngine);
  });
  const EARNED = "snap_countable_earned_income";
  const SAVINGS = "liquid_resource_current_redemption_rate";
  const family: Facts[] = [{ member_age: 40 }, { member_age: 8 }, { member_age: 5 }];

  it("withholds the answer above the lower income limit, above the higher one, and above the savings limit", async () => {
    // For three people in FY2026 the limits are $2,888 (130%) and about $4,400 (200%) a month.
    await withheld({ [EARNED]: 3300 }, family);
    await withheld({ [EARNED]: 6000 }, family);
    await withheld({ [SAVINGS]: 5000 }, family);
    await withheld({ household_size: 1, [EARNED]: 2200 }, [{ member_age: 40 }]);
  }, 60_000);

  it.each(["us-ca-snap", "us-ny-snap", COLORADO])("gives no yes or no where one person's case is open, and the rules' answer to everybody else, in %s", async (slug) => {
    const answer = async (slug: string, person: Facts, facts: Facts = {}) => {
      const result = await compute(slug, facts, [person]);
      return result.kind ?? numericOutput(result as unknown as ShapedResult, "snap_benefit");
    };
    for (const [person, about] of OPEN) {
      expect(await answer(slug, person), `${slug} ${about}`).toBe("snap_not_determined");
      // The person's facts without a list, too much income either way, and a first month, whose amount is missing anyway.
      expect((await compute(slug, { household_size: 1, ...person })).kind, `${slug} ${about}`).toBe("snap_not_determined");
      if (slug === COLORADO) continue;
      expect(await answer(slug, person, { snap_gross_monthly_earned_income: 5000 }), `${slug} ${about}`).toBe(0);
      expect(await answer(slug, person, { household_initial_month: true }), `${slug} ${about}`).toBe("snap_not_determined");
    }
    const months = { member_age: 40, [MONTHS]: 3 };
    for (const [person, benefit] of [
      [{ member_age: 40, [MONTHS]: 2 }, 298], [{ ...months, member_is_pregnant: true }, 298], [{ ...months, member_abawd_weekly_work_hours: 20, member_abawd_monthly_work_hours: 80 }, 298], [{ ...months, [UNFIT]: true }, 298], [{ ...months, [FLAG]: true }, 298], [{ ...months, [HOURS[0]]: 25 }, 298], [{ ...months, [HOURS[1]]: 20 }, 298], [{ ...months, [HOURS[0]]: 24, member_abawd_monthly_work_hours: "" }, 298], [{ ...months, [HOURS[0]]: 24, member_abawd_weekly_work_hours: false }, 298],
      // Nobody who is 62 and says no to every illness is held back by "60 or over or disabled".
      [{ member_age: 62, [FLAG]: true, [MONTHS]: 4, [UNFIT]: false, [CERTIFIED]: false, member_receives_blindness_or_disability_benefits: false }, 0],
      [{ member_age: 62, [FLAG]: true, [MONTHS]: 2 }, 298], [{ member_age: 65, [FLAG]: true, [MONTHS]: 5 }, 298],
      [{ [MONTHS]: 3 }, 298], [{ student_age: 40, [MONTHS]: 3 }, 298], [{ member_age: 40, [HOURS[0]]: 24, member_abawd_weekly_work_hours: 0, [MONTHS]: 5 }, 0], [{ [MONTHS]: 3, [FLAG]: true }, 298], [{ [MONTHS]: 3, member_is_pregnant: true }, 298], [{ member_age: 40, [HOURS[0]]: 19, [MONTHS]: 5 }, 0], [{ member_age: 40, [UNFIT]: true, [CERTIFIED]: true, [MONTHS]: 5 }, 298],
      [{ member_age: 40, [MONTHS]: 5 }, 0], [{ member_age: 30, ...IMMIGRANT }, 0],
      ...NO_WAIT.flatMap((status) => [[{ member_age: 30, member_is_us_citizen: false, [status]: true }, 0], [{ member_age: 30, ...IMMIGRANT, [status]: true, qualified_alien_five_year_status_period_met: true }, 298]]),
      [{ member_age: 30, ...IMMIGRANT, member_is_amerasian_immigrant: true }, 298], [{ member_age: 30, ...IMMIGRANT, member_is_cuban_or_haitian_entrant: true }, 298], [{ member_age: 10, member_is_us_citizen: false }, 0],
      // An age under 18 settles the wait with a green card, and nothing for anybody without one; 20 hours of work a week settle the time limit.
      [{ member_age: 10, ...IMMIGRANT }, 298], [{ member_age: 17, ...IMMIGRANT, member_is_under_age_eighteen: "" }, 298], [{ member_age: 18, ...IMMIGRANT }, 0], [{ member_age: 10, student_age: 19, ...IMMIGRANT }, 0],
      ...HOURS.map((hours): [Facts, number] => [{ member_age: 40, [hours]: 25, [MONTHS]: 5 }, 298]), [{ member_age: 40, [HOURS[0]]: 20, member_abawd_monthly_work_hours: "", [MONTHS]: 5 }, 298], [{ member_age: 40, [HOURS[0]]: 24, member_abawd_monthly_work_hours: 40, [MONTHS]: 5 }, 0],
      // The green card is settled, and the months decide alone: used up either way.
      [{ member_age: 30, ...IMMIGRANT, member_is_refugee: true, [MONTHS]: 5 }, 0],
    ] as Array<[Facts, number]>) expect(await answer(slug, person), `${slug} ${JSON.stringify(person)}`).toBe(benefit);
  }, 60_000);

  it("keeps the amount with three months used and stated earnings of $943 or more a month, and only then", async () => {
    for (const slug of ["us-ca-snap", "us-ny-snap", COLORADO]) {
      const earned = slug === COLORADO ? EARNED : "snap_gross_monthly_earned_income";
      const other = slug === COLORADO ? "other_gain_or_benefit_payments" : "snap_total_monthly_unearned_income";
      const answer = async (facts: Facts, person: Facts) => {
        const result = await compute(slug, facts, [{ member_age: 40, ...person }]);
        return result.kind ?? numericOutput(result as unknown as ShapedResult, "snap_benefit");
      };
      for (const [facts, person, kept] of [
        [{ [earned]: 943 }, {}, true], [{ [earned]: 1200 }, { [HOURS[0]]: 12 }, true], [{ [earned]: 1200 }, { member_weekly_wages: "" }, true], [{ [earned]: 1200 }, { member_weekly_wages: 277 }, true],
        [{ [earned]: 942 }, {}, false], [{ [earned]: "" }, {}, false], [{ [other]: 1200 }, {}, false], [{ [earned]: 500, [other]: 1000 }, {}, false],
        // A weekly wage goes first, and no hours of work leave it unclear whether the job goes on.
        [{ [earned]: 1200 }, { member_weekly_wages: 200 }, false], [{ [earned]: 1200 }, { [HOURS[0]]: 0 }, false],
      ] as Array<[Facts, Facts, boolean]>) {
        const now = await answer(facts, { ...person, [MONTHS]: 3 });
        if (!kept) expect(now, `${slug} ${JSON.stringify([facts, person])}`).toBe("snap_not_determined");
        else {
          expect(now, `${slug} ${JSON.stringify([facts, person])}`).toBeGreaterThan(0);
          expect(now, `${slug} ${JSON.stringify([facts, person])}`).toBe(await answer(facts, { ...person, [MONTHS]: 2 }));
        }
      }
      // With more months a $0 is open from $870 on, four paydays of $217.50, unless something else beside it settles it.
      const GAVE_UP = "member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause";
      for (const [facts, person, wanted] of [
        [{ [earned]: 1200 }, {}, "fact_missing"], [{ [earned]: 943 }, {}, "fact_missing"], [{ [earned]: 870 }, {}, "fact_missing"], [{ [earned]: 1200 }, { [HOURS[0]]: 12 }, "fact_missing"], [{ [earned]: 869.99 }, {}, 0],
        [{ [earned]: 1200 }, { member_weekly_wages: 150 }, 0], [{ [earned]: 1200 }, { [HOURS[0]]: 0 }, 0], [{ [earned]: 1200 }, { [GAVE_UP]: true }, "fact_missing"], [{ [earned]: 869.99 }, { [GAVE_UP]: true }, 0], [{ [other]: 1200 }, {}, 0], [{ [earned]: 1200 }, { member_is_us_citizen: false }, 0],
        [{ [earned]: 1200 }, { member_weekly_wages: 277 }, await answer({ [earned]: 1200 }, { [MONTHS]: 0 })],
      ] as Array<[Facts, Facts, string | number]>) expect(await answer(facts, { ...person, [MONTHS]: 5 }), `${slug} ${JSON.stringify([facts, person])}`).toBe(wanted);
      expect((await compute(slug, { [earned]: 1200 }, [{ member_age: 40, [MONTHS]: 5 }])).error).toBe(WEEKLY_PAY);
      // With another open case beside it the weekly wage alone doesn't settle the answer.
      expect((await compute(slug, { [earned]: 1200 }, [{ member_age: 40, [MONTHS]: 5, ...IMMIGRANT, member_is_refugee: true }])).error).toBe("Axiom can't tell yet whether this person can get SNAP: its rules for this case aren't complete. Your State's SNAP office can tell you.");
      // A student with 20 hours of work is exempt from the time limit too, whatever the week's pay.
      expect((await compute(slug, { [earned]: 1200 }, [{ member_age: 40, [MONTHS]: 5, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true }])).error).toBe(HOURS_OF_WORK);
      expect(await answer({ [earned]: 1200 }, { ...IMMIGRANT, member_is_refugee: true, [MONTHS]: 3 }), slug).toBe("snap_not_determined");
      // Without earnings too: three months are the limit, and still leave the green card open.
      expect(await answer({}, { ...IMMIGRANT, member_is_refugee: true, [MONTHS]: 3 }), slug).toBe("snap_not_determined");
      // Colorado's higher limit stays open for somebody whose green card is.
      if (slug === COLORADO) for (const [savings, months] of [[5000, 0], [5000, 3]]) expect(await answer({ liquid_resource_current_redemption_rate: savings }, { ...IMMIGRANT, member_is_refugee: true, [MONTHS]: months }), `${savings} ${months}`).toBe("snap_not_determined");
      // And with the green card settled, the months are still open.
      expect(await answer({}, { ...IMMIGRANT, member_is_refugee: true, qualified_alien_five_year_status_period_met: true, [MONTHS]: 3 }), slug).toBe("snap_not_determined");
    }
  }, 60_000);

  it("reads a student's paid hours and those in a business of one's own by themselves", async () => {
    const [ALL, PAID, OWN] = HOURS;
    const WEEKLY = "student_self_employment_weekly_earnings";
    for (const slug of ["us-ca-snap", "us-ny-snap", COLORADO]) {
      const earned = { [slug === COLORADO ? EARNED : "snap_gross_monthly_earned_income"]: 900 };
      const answer = async (hours: Facts, facts: Facts = earned) => {
        const result = await compute(slug, facts, [{ member_age: 20, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, ...hours }]);
        return result.kind ?? (numericOutput(result as unknown as ShapedResult, "snap_benefit") > 0 ? "amount" : 0);
      };
      for (const [hours, expected] of [
        [{}, "fact_missing"], [{ [ALL]: 20 }, "fact_missing"], [{ [ALL]: 19 }, 0],
        [{ [ALL]: 20, [OWN]: 0 }, "fact_missing"], [{ [OWN]: 0 }, "fact_missing"], [{ [ALL]: 25, [OWN]: 10 }, 0], [{ [ALL]: 25, [PAID]: 0 }, "fact_missing"], [{ [PAID]: 0 }, "fact_missing"],
        [{ [PAID]: 10 }, 0], [{ [OWN]: 10 }, "fact_missing"], [{ [OWN]: 10, [WEEKLY]: 208 }, 0], [{ [PAID]: 0, [OWN]: 0 }, 0], [{ [ALL]: 25, [PAID]: 10, [OWN]: 10 }, 0], [{ [PAID]: 20, [OWN]: 0 }, "amount"], [{ [ALL]: 25, [OWN]: 25, [WEEKLY]: 300 }, "amount"],
      ] as Array<[Facts, string | number]>) expect(await answer(hours), `${slug} ${JSON.stringify(hours)}`).toBe(expected);
      expect(await answer({ [OWN]: 0 }, {}), slug).toBe(0);
    }
  }, 60_000);

  it("changes no calculation: the answer is the one from before, or the sentence", async () => {
    // Also with a member's blank on top of a number stated for the household, which hides it as before.
    for (const slug of ["us-ca-snap", "us-ny-snap", COLORADO]) {
      for (const [shared, own] of [
        [{ [MONTHS]: 5 }, { member_age: 40, [MONTHS]: "" }], [{ [MONTHS]: 5, member_age: 40 }, { member_age: "", [HOURS[0]]: 25, member_abawd_weekly_work_hours: true }], [{ member_age: 40, [MONTHS]: 5 }, { [HOURS[1]]: 12, [HOURS[2]]: 10 }],
        [{ student_age: 32, [MONTHS]: 3 }, { member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause: true }], [{ [MONTHS]: 3 }, { ...IMMIGRANT, member_is_asylee: true }],
      ] as Array<[Facts, Facts]>) {
        const { program, period, facts, members } = call(slug, shared, [own]);
        const { provenance: _provenance, stamps: _stamps, ...before } = await computeProgram({ program: getProgram(program)!, period, facts, members });
        const { _ms, taken_as_given: _given, ...now } = await compute(slug, shared, [own]);
        if (now.kind === undefined) expect(now, `${slug} ${JSON.stringify([shared, own])}`).toEqual(before);
        else expect(now, `${slug} ${JSON.stringify([shared, own])}`).toMatchObject({ kind: "snap_not_determined" });
      }
    }
  }, 60_000);

  // Colorado's program has about 500 such facts, so they run in three parts: each part takes every third one.
  it.each([["us-ca-snap", 1, 1], ["us-ny-snap", 1, 1], [COLORADO, 1, 3], [COLORADO, 2, 3], [COLORADO, 3, 3]] as Array<[string, number, number]>)("keeps the rules' answer beside a fact that exempts from the three months by itself, and beside no other, in %s, part %i of %i", async (slug, part, parts) => {
    const mine = <T,>(list: T[]) => list.filter((_, i) => i % parts === part - 1);
    const { harmless } = MEMBER_FACTS.programs[slug];
    const own = getProgram(slug)!.inputs.Person.map(({ name }) => name);
    const answer = async (fact: string) => {
      const [person, shared] = own.includes(fact) ? [{ [fact]: true }, {}] : [{}, { [fact]: true }];
      const result = await compute(slug, shared, [{ member_age: 40, member_is_us_citizen: true, [MONTHS]: 3, ...person }]);
      return result.kind ?? numericOutput(result as unknown as ShapedResult, "snap_benefit");
    };
    const alone = harmless.filter(({ only_if }) => !only_if);
    const [settling, others] = [alone.filter((one) => one.settles_time_limit), alone.filter((one) => !one.settles_time_limit)];
    expect(settling.length).toBeGreaterThan(0);
    expect(others.map(({ fact }) => fact)).toContain("spouse_is_deceased");
    for (const { fact } of mine(settling)) expect(await answer(fact), `${slug} ${fact}`).toBe(298);
    // A fact on college brings the question about it first.
    for (const { fact } of mine(others)) expect(["snap_not_determined", "student_facts_missing"], `${slug} ${fact}`).toContain(await answer(fact));
  }, 120_000);

  it("keeps the rules' answer beside an age that isn't a number, and a looked-up rule that is settled", async () => {
    const months = { member_age: 40, [MONTHS]: 3 };
    for (const [person, benefit] of [
      [{ ...months, member_is_pregnant: true }, 298], [{ ...IMMIGRANT, member_age: 40, student_age: false }, 0], [{ ...IMMIGRANT, student_age: false }, 0], [{ ...IMMIGRANT, member_age: 36, student_age: " " }, 0],
    ] as Array<[Facts, number]>) expect(numericOutput((await compute(COLORADO, { household_size: 1, ...person })) as unknown as ShapedResult, "snap_benefit"), JSON.stringify(person)).toBe(benefit);
    expect(await compute(COLORADO, { application_date: "2026-10-05" }, [{ member_age: 40, ...IMMIGRANT, member_is_refugee: true }])).toMatchObject({ kind: "snap_not_determined" });
    // A fact on work settles nothing on immigration.
    for (const person of [{ member_age: 16, ...IMMIGRANT, member_is_under_age_eighteen: false, abawd_snap_benefit_months_in_36_month_period: 0 }, { member_age: 34, ...IMMIGRANT, member_is_asylee: true, member_is_pregnant: true }] as Facts[]) {
      expect(await compute(COLORADO, {}, [person]), JSON.stringify(person)).toMatchObject({ kind: "snap_not_determined" });
    }
    for (const slug of ["us-ca-snap", "us-ny-snap", COLORADO]) {
      expect(await lookup("snap_member_citizenship_or_alien_status_eligible", slug, {}, [months]), slug).toMatchObject({ value: "holds" });
      const refugee = await lookup("snap_member_citizenship_or_alien_status_eligible", slug, { [slug === COLORADO ? EARNED : "snap_gross_monthly_earned_income"]: 5000 }, [{ member_age: 40, ...IMMIGRANT, member_is_refugee: true }]);
      expect(refugee, slug).toMatchObject({ kind: "snap_not_determined" });
    }
  }, 60_000);

  it("gives the same amount as before below them", async () => {
    for (const [facts, members] of [[{ [EARNED]: 1000 }, family], [{ [SAVINGS]: 500 }, family], [{}, [{ member_age: 40 }]]] as Array<[Facts, Facts[]]>) {
      const { program, period, facts: given, members: people } = call(COLORADO, facts, members);
      const before = numericOutput(await computeProgram({ program: getProgram(program)!, period, facts: given, members: people }), "snap_benefit");
      expect(before).toBeGreaterThan(0);
      expect(numericOutput((await compute(COLORADO, facts, members)) as unknown as ShapedResult, "snap_benefit")).toBe(before);
    }
  }, 60_000);
});
