import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { EngineError, runCompiled, type ExecutionRequest, type ExecutionResponse } from "./engine";
import type { Facts } from "./request-builder";
import { MEMBER_FACTS } from "./snap-member-facts";
import { householdSize, isAllotment, leftOpen, MEMBER_CANNOT_GET_SNAP, memberRefusal, memberRules, NOT_CHECKED, readStrictly, withSettledFacts } from "./snap-members";
import { turnOnResources, turnOnSecondWay } from "./snap-colorado";
import { settle } from "./snap-questions";
import { openNeeds, SAVINGS_COLORADO, STANDARD_MEDICAL, ZERO_NEW_YORK } from "./snap-needs";
import { disputedLimits, turnOnLimits } from "./snap-rounding";
import { undeterminedSnap } from "./snap-undetermined";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(),
}));

const slugs = ["us-ca-snap", "us-co-snap", "us-ny-snap"] as const;
const onProvenance = vi.fn();
const tools = createTools(onProvenance);
const context = { toolCallId: "snap-members-test", messages: [] };
type Result = Record<string, unknown>;
/** compute and two lookups, which must agree. */
async function results(program: string, facts: Facts = {}, members?: Facts[]): Promise<Result[]> {
  const given = answers(program);
  const call = { program, ...given, facts: { ...given.facts, household_size: members?.length ?? 3, ...facts }, members: members?.map((m) => ({ facts: m })) };
  return [
    (await tools.compute.execute!(call, context)) as Result,
    (await tools.lookup_value.execute!({ ...call, output: "snap_eligible" }, context)) as Result,
    (await tools.lookup_value.execute!({ ...call, output: "snap_net_income" }, context)) as Result,
  ];
}
const withheld = async (...args: Parameters<typeof results>) => {
  onProvenance.mockClear();
  for (const { _ms, ...result } of await results(...args)) {
    expect(result, JSON.stringify(args)).toEqual({ error: MEMBER_CANNOT_GET_SNAP, kind: "member_cannot_get_snap", program: args[0], hint: expect.any(String) });
  }
  expect(onProvenance).not.toHaveBeenCalled();
};
const given = async (...args: Parameters<typeof results>) => {
  const [computed, ...looked] = await results(...args);
  expect(computed, JSON.stringify(args)).toMatchObject({ program: args[0], primary_output: "snap_benefit" });
  for (const result of looked) expect(result).toMatchObject({ program: args[0], name: expect.any(String) });
};

beforeEach(() => {
  vi.mocked(runCompiled).mockReset().mockImplementation(mockRun());
  onProvenance.mockClear();
});

it("holds dependent outputs when a comparison fails or omits an answer", async () => {
  const co = { program: getProgram("us-co-snap")!, facts: { household_size: 1 } };
  const ny = settle({ program: getProgram("us-ny-snap")!, facts: { household_size: 1, all_household_members_experiencing_homelessness: true, homeless_household_has_shelter_costs: true } });
  for (const missing of [false, true]) {
    vi.mocked(runCompiled).mockImplementation(missing ? mockRun(() => undefined) : async () => { throw new EngineError("probe failed"); });
    expect(await ny.ready[0].turns!(ny.options)).toContain("snap_benefit");
    expect(await turnOnResources(co)).toContain("snap_benefit");
    expect(await turnOnSecondWay(co)).toContain("snap_net_income");
    const three = { program: getProgram("us-ny-snap")!, facts: { household_size: 3, snap_total_monthly_unearned_income: 2880 } };
    expect((await openNeeds(three, ["snap_benefit"], three.program.certified_outputs))?.differ).toContain("snap_benefit");
    const older = { program: getProgram("us-ca-snap")!, facts: { household_size: 1, member_age: 70, snap_member_is_elderly_or_disabled: true } };
    expect((await openNeeds(older, ["snap_benefit"], older.program.certified_outputs))?.differ).toContain("snap_benefit");
    const limit = "ny_snap_categorical_gross_income_limit_200_percent_fpl";
    expect(await disputedLimits(three, [{ name: limit, value: 4442 }])).toEqual(new Set([limit]));
    for (const slug of ["us-ca-snap", "us-ny-snap"]) expect(await turnOnLimits({ program: getProgram(slug)!, ...answers(slug) })).toContain("snap_benefit");
  }
});

describe("a comparison that fails", () => {
  /** An engine that gives every result a value, but for some. */
  const giving = (values: Record<string, number | "holds" | "not_holds">, missing: (name: string, request: ExecutionRequest) => boolean = () => false) => async (_slug: string, request: ExecutionRequest) => ({
    metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
    results: request.queries.map(({ entity_id, period, outputs }) => ({ entity_id, period, outputs: Object.fromEntries(outputs.flatMap((id) => {
      const name = id.split("#").pop()!, value = values[name] ?? 500;
      if (missing(name, request)) return [];
      return [[id, typeof value === "number" ? { kind: "scalar", name, id, dtype: "decimal", value: { kind: "decimal", value: String(value) } } : { kind: "judgment", name, id, outcome: value }]];
    })) })),
  }) as unknown as ExecutionResponse;
  const answer = async (slug: string, facts: Facts, size: number, names = ["snap_benefit", "snap_eligible"]) => {
    const program = getProgram(slug)!;
    const given = answers(slug);
    return (await openNeeds({ program, facts: { ...given.facts, household_size: size, ...facts }, outputsOverride: names }, names, program.certified_outputs))?.answer.error;
  };
  // Three people with $500: far under every limit, as USDA and New York round them.
  const NEW_YORK = {
    snap_eligible: "holds", snap_standard_net_income_eligible: "holds", snap_income_limit_exemption_for_categorically_eligible_household: "holds", snap_household_has_elderly_or_disabled_member: "not_holds",
    snap_net_income_limit_100_percent_fpl_48_states_dc: 2221, snap_gross_income_limit_130_percent_fpl_48_states_dc: 2888, snap_gross_income_limit_165_percent_fpl_48_states_dc: 3665,
    ny_snap_categorical_gross_income_limit_130_percent_fpl: 2888, ny_snap_categorical_gross_income_limit_150_percent_fpl: 3332, ny_snap_categorical_gross_income_limit_200_percent_fpl: 4442,
  } as const;

  it("has a sentence of its own, and never the reason of one that found something", async () => {
    const york = () => answer("us-ny-snap", { snap_total_monthly_unearned_income: 500 }, 3);
    vi.mocked(runCompiled).mockImplementation(giving(NEW_YORK));
    expect(await york()).toBeUndefined();
    vi.mocked(runCompiled).mockImplementation(giving({ ...NEW_YORK, snap_monthly_allotment: 0 }));
    expect(await york()).toBe(ZERO_NEW_YORK);
    // One number is missing at a time: the amount for the household of three, and one that only the limits read.
    for (const name of ["snap_monthly_allotment", "snap_standard_deduction"]) {
      vi.mocked(runCompiled).mockImplementation(giving(NEW_YORK, (one) => one === name));
      expect(await york(), name).toBe(NOT_CHECKED);
    }
    // Colorado's medical deduction, where only the second calculation fails.
    const colorado = (names?: string[]) => answer("us-co-snap", { total_medical_expenses: 50 }, 1, names);
    const second = ({ dataset }: ExecutionRequest) => dataset.inputs.some((one) => one.name.endsWith("#input.total_medical_expenses") && Number(one.value.value) === 200);
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => giving({ snap_eligible: "holds", snap_benefit: second(request) ? 90 : 80 })(slug, request));
    expect(await colorado()).toBe(STANDARD_MEDICAL);
    // A figure that is held with the benefit has its reason, also where both calculations agree on the figure.
    expect(await colorado(["snap_net_income"])).toBe(STANDARD_MEDICAL);
    vi.mocked(runCompiled).mockImplementation(giving({ snap_eligible: "holds" }, (name, request) => name === "snap_benefit" && second(request)));
    expect(await colorado()).toBe(NOT_CHECKED);
    // And its limit on savings.
    const savings = () => answer("us-co-snap", { snap_member_is_elderly_or_disabled: true, home_and_surrounding_property_value: 9000 }, 1);
    for (const [missing, error] of [["", SAVINGS_COLORADO], ["snap_real_property_resource_value", NOT_CHECKED]]) {
      vi.mocked(runCompiled).mockImplementation(async (slug, request) => giving({ snap_eligible: request.dataset.inputs.some((one) => one.name.endsWith("#input.home_and_surrounding_property_value") && Number(one.value.value) === 9000) ? "holds" : "not_holds", snap_gross_monthly_income: 3000 }, (name) => name === missing)(slug, request));
      expect(await savings(), missing).toBe(error);
    }
  });

  it("holds a result that is there without its amount", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun());
    const colorado = { program: getProgram("us-co-snap")!, facts: { household_size: 1 } };
    expect(await undeterminedSnap(colorado)).toBeNull();
    vi.mocked(runCompiled).mockImplementation(giving({ snap_eligible: "holds" }, (name) => name === "snap_benefit"));
    expect(await undeterminedSnap(colorado)).toMatchObject({ kind: "snap_not_determined", error: NOT_CHECKED });
  });
});

describe("a household in which somebody can't get SNAP", () => {
  it("the four rules, and California's household bar, are checked", () => {
    const names = (slug: string) => memberRules(getProgram(slug)!).map((r) => r.name).join(" ");
    for (const slug of slugs) for (const rule of ["citizenship", "ssn_requirement", "student", "work_requirement"]) expect(names(slug), slug).toContain(rule);
    expect(names("us-ca-snap")).toContain("calfresh_mce_member_household_exclusion_applies");
    for (const program of getCatalog().programs.filter((p) => p.program_id === "snap")) expect(memberRules(program).length, program.slug).toBeGreaterThan(0);
  });

  it("gets no answer when the second of three members fails any one rule", async () => {
    for (const slug of slugs) {
      for (const { name } of memberRules(getProgram(slug)!)) {
        vi.mocked(runCompiled).mockImplementation(
          mockRun((rule, entity) => (rule === name && entity === "person:2" ? (passing(rule) === "holds" ? "not_holds" : "holds") : passing(rule)))
        );
        await withheld(slug, {}, [{}, {}, {}]);
      }
    }
  });

  it("gets none when a member's result is missing, or the check fails", async () => {
    for (const slug of slugs) {
      vi.mocked(runCompiled).mockImplementation(mockRun((rule, entity) => (/student/.test(rule) && entity === "person:3" ? undefined : passing(rule))));
      await withheld(slug, {}, [{}, {}, {}]);
      // The household's own calculation went through; the check of its members didn't.
      vi.mocked(runCompiled).mockImplementation(async (program, request) => {
        if (request.mode === "fast") throw new EngineError("axiom-engine 500");
        return mockRun()(program, request);
      });
      await withheld(slug, {}, [{}, {}, {}]);
      await withheld(slug);
    }
  });

  it("keeps a stated fact's sentence, for the rest of the answer too, when the engine's other runs fail or don't finish", async () => {
    const chat = [{ role: "user", text: "No savings, nobody is disabled, not in New York City. SNAP?" }] as const;
    const runs: Array<[string, () => Promise<never>]> = [
      ["lost", () => Promise.reject(new TypeError("fetch failed"))], ["engine error", () => Promise.reject(new EngineError("axiom-engine 500"))], ["no end", () => new Promise<never>(() => {})],
    ];
    for (const slug of slugs) {
      const fact = MEMBER_FACTS.programs[slug].stops.find(({ alone, several, value, unless, fact: name }) => alone && several === "member" && value === undefined && !unless && getProgram(slug)!.inputs.Person.some((one) => one.name === name))!.fact;
      const { facts } = answers(slug);
      const call = (size: number, own: Facts) => ({ program: slug, facts: { ...facts, household_size: size }, members: [40, 38].slice(0, size).map((member_age, i) => ({ facts: { member_age, member_is_us_citizen: true, ...(i === 0 && own) } })) });
      for (const size of [1, 2]) {
        const { error } = (await tools.compute.execute!(call(size, { [fact]: true }), context)) as Result;
        expect(error, slug).toEqual(expect.any(String));
        for (const [how, broken] of runs) {
          // For one person alone the full month is asked for too; the engine's own time limit ends a run.
          if (how === "no end" && size === 1) continue;
          for (const name of ["compute", "lookup_value"] as const) {
            const inChat = createTools(undefined, chat);
            const use = (own: Facts) => (inChat[name].execute as unknown as (args: object, context: object) => Promise<unknown>)({ ...call(size, own), ...(name === "lookup_value" && { output: "snap_benefit" }) }, context);
            vi.mocked(runCompiled).mockImplementation(async (program, request) => (request.mode === "fast" ? broken() : mockRun()(program, request)));
            expect(await use({ [fact]: true }), `${slug} ${size} ${how} ${name}`).toMatchObject({ kind: "member_cannot_get_snap", error });
            vi.mocked(runCompiled).mockImplementation(mockRun());
            expect(await use({}), `${slug} ${size} ${how} ${name}`).toMatchObject({ kind: "member_cannot_get_snap", error });
          }
        }
      }
    }
  });

  it("keeps the sentence for a fact on no list when the results on how the office handles a case fail", async () => {
    const slug = "us-ca-snap";
    const [asked] = MEMBER_FACTS.programs[slug].other_results;
    const call = { program: slug, facts: { ...answers(slug).facts, household_size: 1, gross_monthly_income: 900 }, members: [{ facts: { member_age: 40 } }], extra_outputs: [asked] };
    const { other_results, ...refused } = (await tools.compute.execute!(call, context)) as Result;
    expect(refused).toMatchObject({ kind: "member_cannot_get_snap", error: expect.stringMatching(/^I can't tell/) });
    expect(other_results).toEqual(expect.any(Array));
    vi.mocked(runCompiled).mockImplementation(async (program, request) => {
      if (!request.queries.some(({ outputs }) => outputs.some((key) => key.endsWith("snap_benefit")))) throw new EngineError("axiom-engine 500");
      return mockRun()(program, request);
    });
    const { _ms, ...without } = (await tools.compute.execute!(call, context)) as Result;
    expect({ ...without, _ms: refused._ms }).toEqual(refused);
  });

  it("gets none on a fact that says so by itself, wherever it stands", async () => {
    const triggers: Record<(typeof slugs)[number], string> = {
      "us-ca-snap": "member_disqualified_for_intentional_program_violation",
      "us-co-snap": "individual_is_ineligible_for_snap",
      "us-ny-snap": "household_member_ineligible_to_participate_in_snap",
    };
    for (const slug of slugs) {
      await withheld(slug, { [triggers[slug]]: true });
      await given(slug, { [triggers[slug]]: false });
    }
    await withheld("us-co-snap", {}, [{}, { individual_is_ineligible_for_snap: true }]);
    await withheld("us-co-snap", { disqualified_or_sanctioned_member_count: 1 });
  });

  it("an amount of SNAP is told by its name and its unit, not a table value, an income or a count", () => {
    const amounts = (slug: string) => getProgram(slug)!.outputs.filter(({ name }) => isAllotment(getProgram(slug)!, name)).map(({ name }) => name).sort();
    const everywhere = ["snap_allotment_before_minimum", "snap_benefit", "snap_calculated_monthly_allotment_before_minimums", "snap_monthly_allotment", "snap_regular_month_allotment"];
    expect(Object.fromEntries(slugs.map((slug) => [slug, amounts(slug).filter((name) => !everywhere.includes(name))]))).toEqual({
      "us-ca-snap": ["cfap_food_stamp_benefits_after_federal_fsp_all_members_eligible_cap", "first_month_allotment_computed_by_reciprocal_table_or_formula", "food_stamp_monthly_allotment_from_coupon_allotment_tables", "monthly_issuance_after_minimum_prorated_allotment_rule", "prorated_allotment_rounded_down_to_whole_dollar", "snap_initial_month_issued_allotment"],
      "us-co-snap": ["departing_household_benefit_amount_due", "departing_resident_required_allotment_amount", "eligible_second_period_retroactive_prorated_benefit_amount", "snap_allotment", "snap_initial_month_allotment_after_minimum_issuance", "snap_initial_month_prorated_allotment"],
      "us-ny-snap": ["initial_month_benefit_level", "snap_initial_month_issued_allotment"],
    });
    for (const slug of slugs) expect(amounts(slug)).toEqual(expect.arrayContaining(everywhere));
    expect(isAllotment(getProgram("us-fiit")!, "regular_tax_before_credits")).toBe(false);
  });

  it("everybody else gets the answer as before", async () => {
    for (const slug of slugs) {
      await given(slug);
      await given(slug, {}, [{ member_age: 40 }, { member_age: 8 }, {}]);
    }
  });

  it("a person living alone gets the rules' own answer", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : /student/.test(rule) ? "not_holds" : passing(rule))));
    for (const slug of slugs) await given(slug, { household_size: 1 }, [{ member_refused_or_failed_to_provide_or_apply_for_ssn: true }]);
  });

  it("a household of unknown size is asked about it, and the corrected call goes through", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" || /citizenship/.test(rule) ? "not_holds" : passing(rule))));
    const refugee = { member_is_refugee: true, member_is_us_citizen: false };
    for (const program of slugs) {
      const inChat = createTools(undefined, [{ role: "user", text: "No savings, nobody is disabled. SNAP?" }]);
      const call = async (facts: Facts) => (await inChat.compute.execute!({ program, facts }, context)) as Result;
      expect(await call(refugee), program).toMatchObject({ kind: "members_missing", ask: "How many people live in your household?" });
      expect(await call({ ...refugee, household_size: 1 }), program).toMatchObject({ primary_output: "snap_benefit" });
    }
  });

  it("a $0 stays beside a fact that could lift something else, and is open where the rules show no other cause or not all, or no amount", async () => {
    for (const slug of slugs) {
      const program = getProgram(slug)!;
      const { harmless, zero_causes } = MEMBER_FACTS.programs[slug];
      const lifting = harmless.find(({ fact, lifts, lifts_if, only_if }) => lifts?.includes("time_limit") && !lifts_if && !only_if && program.inputs.Person.some(({ name }) => name === fact))!.fact;
      type Answers = Record<string, "holds" | "not_holds" | number | null>;
      // Every result that a $0 can rest on, none of them failing, with other answers for some; null is one that the engine doesn't give.
      const fine: Answers = Object.fromEntries(zero_causes.flatMap(({ result, fails, unless }) => [[result, fails === "not_holds" ? "holds" : fails === "holds" ? "not_holds" : 12], ...(unless ? [[unless, "not_holds"]] : [])]));
      const refusal = (some: Answers, size = 1) => {
        const engine: Answers = { ...fine, snap_monthly_allotment: 0, ...some };
        vi.mocked(runCompiled).mockImplementation(async (name, request) => {
          const { results: found, ...rest } = await mockRun((rule) => (rule in engine ? (typeof engine[rule] === "string" ? (engine[rule] as "holds") : undefined) : passing(rule)))(name, request);
          const numbers = (i: number) => request.queries[i].outputs.map((key) => [key, key.split("#").pop()!]).filter(([, rule]) => typeof engine[rule] === "number");
          return { ...rest, results: found.map((one, i) => ({ ...one, outputs: { ...one.outputs, ...Object.fromEntries(numbers(i).map(([id, rule]) => [id, { kind: "scalar" as const, name: rule, id, dtype: "decimal", value: { kind: "decimal", value: Number(engine[rule]) } }])) } })) };
        });
        return memberRefusal({ program, facts: { ...answers(slug).facts, household_size: size }, members: [{ facts: { member_age: 40, [lifting]: true } }, ...(size > 1 ? [{ facts: { member_age: 40 } }] : [])] });
      };
      const [out, open] = [{ snap_eligible: "not_holds" } as Answers, leftOpen(program)];
      const limit = zero_causes.find(({ cause }) => cause === "limits")!.result;
      expect(await refusal({ ...out, [limit]: "not_holds" }), slug).toBeNull();
      expect(await refusal({ ...out, [limit]: "not_holds", snap_household_state_resident: null }), slug).toEqual(open);
      expect(await refusal(out), slug).toEqual(open);
      expect([await refusal({ ...out, [limit]: "not_holds" }, 2), await refusal(out, 2)], slug).toEqual([null, open]);
      // An eligible household whose income leaves it nothing.
      expect(await refusal({ snap_calculated_monthly_allotment_before_minimums: 0 }), slug).toBeNull();
      expect(await refusal({}), slug).toEqual(open);
      // The check gives no amount: then nobody knows whether it's $0. An amount stays.
      expect([await refusal({ snap_monthly_allotment: null }), await refusal({ snap_monthly_allotment: 88 })], slug).toEqual([open, null]);
      for (const { result, fails, unless } of zero_causes) {
        if (!unless) continue;
        expect(await refusal({ ...out, [result]: fails as "holds" }), unless).toBeNull();
        expect(await refusal({ ...out, [result]: fails as "holds", [unless]: "holds" }), unless).toEqual(open);
      }
    }
  });

  it("a list shorter than the household is refused, and so is a student of unknown age or hours who lives alone", async () => {
    for (const slug of slugs) {
      for (const result of await results(slug, { household_size: 3 }, [{}, {}])) {
        expect(result).toMatchObject({ kind: "members_missing", hint: expect.stringContaining("has 3 people, but members[] lists 2") });
      }
      const student = { enrolled_in_college_or_university_degree_program: true };
      for (const result of await results(slug, { household_size: 1 }, [student])) {
        expect(result).toMatchObject({ kind: "student_facts_missing", ask: "How old is the student, and is the student enrolled at least half time?", error: expect.stringContaining("two more answers") });
      }
      const [AGED, HALF] = [{ member_age: 20 }, { enrolled_at_least_half_time: true }];
      for (const [facts, ask] of [[AGED, "Is the student enrolled at least half time?"], [{ member_is_under_age_eighteen: true }, "Is the student enrolled at least half time?"], [HALF, "How old is the student?"], [{ ...HALF, member_age: " " }, "How old is the student?"]] as Array<[Facts, string]>) {
        for (const result of await results(slug, { household_size: 1 }, [{ ...student, ...facts }])) expect(result).toMatchObject({ kind: "student_facts_missing", ask, error: `Axiom needs one more answer before it calculates SNAP. ${ask}` });
      }
      for (const facts of [{ ...AGED, ...HALF }, { member_is_under_age_eighteen: true, ...HALF }]) await given(slug, { household_size: 1 }, [{ ...student, ...facts }]);
      await given(slug, { household_size: 1 }, [{ ...student, enrolled_at_least_half_time: false }]);
    }
  });
});

describe("how a member's facts are read for the check", () => {
  const COLLEGE = "enrolled_in_college_or_university_degree_program";
  const HALF_TIME = "enrolled_at_least_half_time";
  const MONTHS = "snap_abawd_countable_months_in_three_year_period";

  it("an unstated age counts as 18, a stated one under any name", () => {
    expect(readStrictly({})).toEqual({ member_age: 18, student_age: 18 });
    expect(readStrictly({ member_age: 8 })).toEqual({ student_age: 8 });
    expect(readStrictly({ person_age: 40 })).toEqual({ member_age: 40, student_age: 40 });
    expect(readStrictly({ member_is_under_age_eighteen: true })).toEqual({ member_age: 0, student_age: 0 });
  });

  it("an age under 18 settles the wait only for somebody who is said to be no citizen, and where the rules read it", () => {
    const [CHILD, HOURS] = [{ member_age: 10, member_is_us_citizen: false }, { member_age: 40, member_weekly_work_hours: 25, [MONTHS]: 4 }];
    const settled = (slug: string, own: Facts) => withSettledFacts({ program: getProgram(slug)!, period: "2026-01", facts: { household_size: 2 }, members: [{ facts: own }, { facts: {} }] }).members![0].facts;
    for (const slug of slugs) {
      expect(settled(slug, CHILD)).toEqual({ ...CHILD, member_is_under_age_eighteen: true });
      for (const own of [{ member_age: 10 }, { member_age: 10, member_is_us_citizen: true }] as Facts[]) expect(settled(slug, own)).toEqual(own);
      expect(settled(slug, HOURS)).toEqual({ ...HOURS, member_abawd_weekly_work_hours: 25 });
    }
    // Arizona's rules here have both inputs, and no result reads them.
    for (const own of [CHILD, HOURS] as Facts[]) expect(settled("us-az-snap", own)).toEqual(own);
  });

  it("in college counts as at least half time unless said otherwise", () => {
    expect(readStrictly({ [COLLEGE]: true })).toMatchObject({ [HALF_TIME]: true });
    expect(readStrictly({ [COLLEGE]: true, [HALF_TIME]: false })).not.toHaveProperty(HALF_TIME);
    expect(readStrictly({ person_is_enrolled_at_least_half_time_in_institution_of_higher_education: true })).toMatchObject({ [COLLEGE]: true, [HALF_TIME]: true });
    expect(readStrictly({ member_age: 20, member_is_full_time_student: true })).toMatchObject({ [COLLEGE]: true });
    expect(readStrictly({ member_age: 8, member_is_full_time_student: true })).toEqual({ student_age: 8 });
  });

  it("three months without work count as used up", () => {
    expect(readStrictly({ [MONTHS]: 3 })).toMatchObject({ [MONTHS]: 4 });
    expect(readStrictly({ [MONTHS]: 2 })).not.toHaveProperty(MONTHS);
  });

  it("the household is as large as the largest number stated", () => {
    expect(householdSize({})).toBeNull();
    expect(householdSize({ facts: { household_size: 2 }, members: [{}, {}, {}] })).toBe(3);
    expect(householdSize({ facts: { household_size: 2, household_size_including_disqualified_members: 3 } })).toBe(3);
  });
});
