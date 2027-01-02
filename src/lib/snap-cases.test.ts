import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { CATALOG_OVERLAY } from "./catalog-overlay";
import { getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { checkGrounding } from "./grounding";
import { answerStream } from "./paused-answer";
import { computeProgram, type Facts } from "./request-builder";
import { ADDED_FACTS, ENERGY_AID } from "./snap-added-facts";
import { WHO_COUNTS, withLines } from "./snap-cases";
import households from "./snap-cases.households.json";
import { givenLines, type Given } from "./snap-given";
import { CANNOT_TELL, MEMBER_CANNOT_GET_SNAP } from "./snap-members";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";

const CA = "us-ca-snap";
const NY = "us-ny-snap";
const CO = "us-co-snap";
const LAND = "This counts one of the two land values. If they belong to two pieces of land, the answer may be different. Your county office can tell you.";
const HOME = "If you left a home that you pay for because of work, training, illness or a disaster and plan to go back, its costs may count. Your county office can tell you.";

describe.skipIf(!engineAvailable())("SNAP facts that the rules can't count yet, on the compiled rules", () => {
  const tools = createTools();
  const context = { toolCallId: "snap-cases-test", messages: [] };
  type Result = { kind?: string; error?: string; value?: unknown; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }> };

  const INCOME = { other_gain_or_benefit_payments: 1000 };
  const SOLD = { transferred_resources_sold_or_traded_at_or_near_fair_market_value: true };
  const GIFT = { resource_transfer_by_counted_person_within_review_period: true, resource_transferred_knowingly_to_qualify_for_snap: true };
  const VALUES = { real_property_county_assessor_actual_value: 2000, real_property_current_assessed_valuation: 150 };
  const LEFT = { ...INCOME, all_household_members_experiencing_homelessness: true, homeless_household_free_shelter_all_month: true, household_shelter_costs_incurred: 900 };
  const BACK = "temporary_absence_for_allowed_reason_with_intent_to_return";
  const OLD = { member_age: 70, snap_member_is_elderly_or_disabled: true };
  const NO_SSN = { member_refused_or_failed_to_provide_or_apply_for_ssn: true };

  /** Facts, the benefit, the sentences under it, and what looked-up results
   *  give: a value, and the sentences unless there are none. */
  type Row = [Facts, Facts, number, string[], Record<string, [unknown, string[]?]>];
  const CASES: Array<[string, string, Row[]]> = [
    [CO, "two values for land, one, and two for somebody who can't get SNAP", [
      [VALUES, {}, 298, [LAND], { snap_eligible: ["holds", [LAND]], snap_real_property_fair_market_value: [2000], snap_member_citizen_or_national_status_eligible: ["holds"] }],
      [{ real_property_county_assessor_actual_value: 2000 }, {}, 298, [], {}],
      [VALUES, NO_SSN, 0, [], { snap_eligible: ["not_holds"] }],
    ]],
    [CO, "a home left behind, and one with a word on going back", [
      [LEFT, {}, 60, [HOME], { snap_regular_month_allotment: [60, [HOME]], snap_member_citizen_or_national_status_eligible: ["holds"] }],
      [{ ...LEFT, [BACK]: false }, {}, 60, [], { snap_regular_month_allotment: [60] }],
      [{ ...LEFT, [BACK]: true }, {}, 60, [], { snap_eligible: ["holds"], snap_net_income: [791] }],
    ]],
    [CO, "both in one result", [[{ ...VALUES, ...LEFT }, {}, 60, [LAND, HOME], {}]]],
    [CO, "two values for land beside medical bills", [
      [{ ...VALUES, ...INCOME, total_medical_expenses: 300 }, OLD, 140, [LAND], { snap_regular_month_allotment: [140, [LAND]] }],
      [{ ...INCOME, total_medical_expenses: 300 }, OLD, 140, [], { snap_regular_month_allotment: [140] }],
    ]],
  ];
  const call = (program: string, facts: Facts, person: Facts) => ({ program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, ...facts }, members: [{ facts: { member_age: 40, ...person } }] });
  const compute = async (...args: Parameters<typeof call>) => (await tools.compute.execute!(call(...args), context)) as Result;
  const lookup = async (output: string, ...args: Parameters<typeof call>) => (await tools.lookup_value.execute!({ ...call(...args), output }, context)) as Result;

  it.each(CASES)("%s, %s: the result from before, with its sentences", async (program, _case, rows) => {
    for (const [facts, person, benefit, notes, others] of rows) {
      const result = await compute(program, facts, person);
      expect(result.outputs).toEqual((await computeProgram({ ...call(program, facts, person), program: getProgram(program)! })).outputs);
      expect([result.outputs?.find(({ name }) => name === "snap_benefit")?.value, result.taken_as_given?.printed_notes ?? []], JSON.stringify(facts)).toEqual([benefit, notes]);
      for (const [output, [value, under = []]] of Object.entries<[unknown, string[]?]>({ snap_benefit: [benefit, notes], ...others })) {
        const looked = await lookup(output, program, facts, person);
        expect([looked.value, looked.taken_as_given?.printed_notes ?? []], `${output} ${JSON.stringify(facts)}`).toEqual([value, under]);
      }
    }
  }, 60_000);

  it("something sold at its value, and something given away beside it, as the hint asks for it: the rules' answers", async () => {
    expect(CATALOG_OVERLAY[CO].hints!.transferred_resources_sold_or_traded_at_or_near_fair_market_value).toContain("If something was given away too, leave this out.");
    const [sold, gift] = [await compute(CO, { ...GIFT, ...SOLD }, {}), await compute(CO, GIFT, {})];
    expect(sold.outputs?.find(({ name }) => name === "snap_benefit")?.value).toBe(298);
    expect(gift).toMatchObject({ kind: "snap_not_determined", error: UNDETERMINED[CO] });
    expect((await lookup("snap_benefit", CO, { ...GIFT, ...SOLD }, {})).value).toBe(298);
    expect((await lookup("snap_benefit", CO, GIFT, {})).error).toBe(gift.error);
  }, 60_000);
});

const LINES: Record<string, string> = {
  bills: "Do you pay for heating or cooling separately from rent or your mortgage? Either can count. If neither applies, a phone bill or two different kinds of qualifying utility costs may help.",
  older: "If someone is 60 or older or has a disability, ask your county about energy assistance. It may increase your CalFresh even when heat is included in rent.",
  homeless: "Ask your county to compare the homeless shelter deduction with your actual shelter costs and any utility allowance.",
  medical: "If someone is 60 or older or has a disability, ask your county about medical costs you pay yourself. Verified costs over $35 a month may increase your CalFresh.",
};
const NOT_ASKED: Record<string, string> = {
  [CA]: "no strike, no large cash lottery or gambling win, and no end or cut of CalWORKs that counts for CalFresh",
  [NY]: "no strike and no large cash lottery or gambling win that counts for SNAP",
};
/** What is taken as given after a no to energy assistance, in the cases that turn on it. */
const NO_AID = `no help with heating or cooling costs of more than $20 from a program such as LIHEAP this month or in the 12 months before, ${NOT_ASKED[CA]}`;

describe.skipIf(!engineAvailable())("what goes with a benefit in California and New York, on the compiled rules", () => {
  const tools = createTools();
  const context = { toolCallId: "snap-lines-test", messages: [] };
  type Result = Record<string, unknown> & { kind?: string; value?: unknown; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }> };
  type Call = { program: string; period?: string; facts: Facts; members: Array<{ facts: Facts }> };
  const compute = async (call: Call) => (await tools.compute.execute!(call, context)) as unknown as Result;
  const lookup = async (output: string, call: Call) => (await tools.lookup_value.execute!({ ...call, output }, context)) as unknown as Result;
  const benefitOf = (result: Result) => result.outputs?.find(({ name }) => name === "snap_benefit")?.value;
  const added = ({ taken_as_given }: Result) => [taken_as_given?.not_asked, taken_as_given?.sentences ?? []];
  const one = (program: string, facts: Facts, person: Facts = {}): Call => ({
    program, period: SNAP_TEST_PERIOD, facts: { household_size: 1, ...facts }, members: [{ facts: { member_age: 40, member_is_us_citizen: true, ...person } }],
  });
  const OLDER = { member_age: 70, snap_member_is_elderly_or_disabled: true };
  const HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
  const RENT = { snap_total_monthly_unearned_income: 1209, household_shelter_costs_incurred: 800 };

  it("stands with each household that it fits and with no other, and changes nothing else", async () => {
    for (const { members, benefit, lines, asks_first = false, ...rest } of households as unknown as Array<Omit<Call, "members"> & { members: Facts[]; benefit: number | null; lines: string[]; asks_first?: boolean }>) {
      const call = { ...rest, members: members.map((facts) => ({ facts })) };
      const first = await compute(call);
      // The stored households say which of them are asked for the energy assistance first.
      const asked = asks_first;
      expect(first.kind === "energy_aid_missing", JSON.stringify(call)).toBe(asked);
      if (asked) call.facts = { ...call.facts, [ENERGY_AID]: false };
      const result = asked ? await compute(call) : first;
      if (benefit === null) {
        expect([result.error, result.taken_as_given], JSON.stringify(call)).toEqual([members.length === 1 ? CANNOT_TELL : MEMBER_CANNOT_GET_SNAP, undefined]);
        continue;
      }
      const piece = lines.includes("given") ? `, ${asked ? NO_AID : NOT_ASKED[call.program]}` : "";
      const sentences = [...lines.flatMap((line) => LINES[line] ?? []), ...(call.program === CO && benefit > 0 ? [CLOSING] : [])].join(" ");
      expect([benefitOf(result), givenLines([result.taken_as_given!])], JSON.stringify(call))
        .toEqual([benefit, `This takes as given: ${result.taken_as_given!.facts}${piece}. If one of these is wrong, tell me.${sentences && `\n\n${sentences}`}`]);
      const { outputs, applied } = await computeProgram({ ...call, program: getProgram(call.program)! });
      expect([result.outputs, result.applied], JSON.stringify(call)).toEqual([outputs, applied]);
    }
  }, 120_000);

  it("stands with a looked-up benefit or a yes or no on it; a figure behind it has what is taken as given only", async () => {
    for (const [call, values, notes] of [
      [one(CA, { ...RENT, [ENERGY_AID]: false }, OLDER), [88, 88, 88, "holds"], [LINES.bills, LINES.older]],
      [one(CA, RENT), [88, 88, 88, "holds"], [LINES.bills]],
      [one(CA, { ...RENT, snap_countable_financial_resources: 9000, household_was_issued_pub_275: false }), [0, 88, 0, "not_holds"], [LINES.bills]],
      [one(CA, { ...RENT, [HEATING]: true }), [221, 221, 221, "holds"], []],
      [one(CA, { snap_claimed_homeless_shelter_deduction: 199 }), [298, 298, 298, "holds"], []],
    ] as Array<[Call, unknown[], string[]]>) {
      const given = ENERGY_AID in call.facts ? NO_AID : NOT_ASKED[CA];
      for (const [i, output] of ["snap_benefit", "snap_monthly_allotment", "snap_regular_month_allotment", "snap_eligible"].entries()) {
        const result = await lookup(output, call);
        expect([result.value, ...added(result)], `${output} ${JSON.stringify(call)}`).toEqual([values[i], given, notes]);
      }
      for (const output of ["snap_net_income", "snap_excess_shelter_deduction"]) expect(added(await lookup(output, call)), output).toEqual([given, []]);
      expect(await lookup("snap_maximum_allotment", call)).not.toHaveProperty("taken_as_given");
    }
    expect(added(await lookup("snap_eligible", one(NY, {})))).toEqual([NOT_ASKED[NY], []]);
    expect(added(await lookup("snap_eligible", one(NY, { snap_total_monthly_unearned_income: 9000 })))).toEqual([NOT_ASKED[NY], []]);
    expect(added(await compute(one(CO, { liquid_resource_current_redemption_rate: 0 })))).toEqual([undefined, []]);
  }, 60_000);

  const CLOSING = "Rent for a home that your household has left for good isn't a shelter cost. A strike may also affect your SNAP.";
  const SAYS: Record<string, string> = {
    compare: "Ask your county to compare the fixed deduction for homeless households with your actual shelter costs. This calculation may leave out both.",
    fixed: "Ask your county to compare the fixed deduction for homeless households with your actual shelter costs. This calculation counts the fixed one.",
    care: "If you owe an outside provider for dependent care billed or due this month, ask your county to count it even before you pay.",
    support: "If your child support order has changed, ask your county which amount counts from now on.",
    heater: "A space heater used for extra heat doesn't qualify you for the heating allowance by itself. If it's your main heat, ask your county.",
    rentals: "If you rent out more than one property, ask your county whether the 20 hours a week are needed for each one. That can change your SNAP.",
    gifts: "Some cash gifts count even if they're unexpected. Tell your county who gave them, how much and how often.",
    medical: "If someone is 60 or older or has a disability, ask your county office about medical costs you pay yourself. Verified costs over $35 a month may increase your SNAP.",
  };
  const WAGES = { [NY]: { snap_gross_monthly_earned_income: 900 }, [CO]: { snap_countable_earned_income: 1000 } };
  const HOMELESS = { all_household_members_experiencing_homelessness: true, household_shelter_costs_incurred: 300 };
  const FREE = { homeless_household_free_shelter_all_month: true };
  it("withholds New York's unsupported fixed shelter deduction even in a call without a chat", async () => {
    const unknown = await compute(one(NY, { ...WAGES[NY], all_household_members_experiencing_homelessness: true }));
    expect(unknown).toMatchObject({ kind: "fact_missing", error: expect.stringContaining("place to stay") });
    for (const costs of [HOMELESS, { ...HOMELESS, homeless_household_has_shelter_costs: true }]) {
      const held = await compute(one(NY, { ...WAGES[NY], ...costs }));
      expect(held).toMatchObject({ kind: "member_cannot_get_snap", error: expect.stringContaining("standard shelter deduction") });
      expect(held.outputs).toBeUndefined();
      // Without an income it's the most in any case.
      expect(benefitOf(await compute(one(NY, costs)))).toBe(298);
    }
  }, 60_000);

  const HEATER = { household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage: true, household_pays_electricity_utility_cost: true };
  const CARE = { dependent_care_expense_necessary_for_work_or_training: true };
  const SUPPORT = { average_monthly_child_support_paid: 200, estimated_monthly_child_support_paid: 350 };
  it.each([
    [NY, WAGES[NY], { ...HOMELESS, ...FREE }, []], [NY, WAGES[NY], { household_shelter_costs_incurred: 300 }, []],
    [NY, WAGES[NY], { homeless_household_has_shelter_costs: true }, []],
    [CO, WAGES[CO], { ...HOMELESS, verified_higher_homeless_shelter_costs: true }, ["compare"]], [CO, WAGES[CO], { verified_higher_homeless_shelter_costs: true }, []], [CO, WAGES[CO], HOMELESS, ["compare"]],
    [CO, WAGES[CO], { ...HOMELESS, homeless_household_has_shelter_costs: true }, ["fixed"]], [CO, WAGES[CO], { all_household_members_experiencing_homelessness: true, homeless_household_has_shelter_costs: true }, ["fixed"]],
    [CO, {}, { ...HOMELESS, homeless_household_has_shelter_costs: true }, []], [CO, WAGES[CO], { ...HOMELESS, homeless_household_has_shelter_costs: true, verified_higher_homeless_shelter_costs: true }, ["compare"]],
    [CO, WAGES[CO], { all_household_members_experiencing_homelessness: true, homeless_household_has_shelter_costs: false }, []], [CO, WAGES[CO], { household_shelter_costs_incurred: 300 }, []],
    [CO, {}, { ...HOMELESS, verified_higher_homeless_shelter_costs: true }, []],
    [CO, WAGES[CO], CARE, ["care"]], [CO, WAGES[CO], { ...CARE, dependent_care_expenses_paid: 50 }, []], [CO, WAGES[CO], { dependent_care_expenses_paid: 0 }, []], [CO, {}, CARE, []],
    [CO, WAGES[CO], SUPPORT, ["support"]], [CO, {}, SUPPORT, ["support"]], [CO, WAGES[CO], { ...SUPPORT, estimated_monthly_child_support_paid: 0 }, ["support"]],
    [CO, WAGES[CO], { ...SUPPORT, average_monthly_child_support_paid: 0 }, ["support"]],
    [CO, WAGES[CO], { ...SUPPORT, estimated_monthly_child_support_paid: 200 }, []], [CO, WAGES[CO], { average_monthly_child_support_paid: 200 }, []], [CO, WAGES[CO], { estimated_monthly_child_support_paid: 200 }, []],
    [CO, WAGES[CO], HEATER, ["heater"]], [CO, {}, HEATER, ["heater"]], [CO, WAGES[CO], { ...HEATER, household_pays_electricity_utility_cost: false }, []], [CO, WAGES[CO], { household_pays_electricity_utility_cost: true }, []],
    [CO, WAGES[CO], { average_rental_property_management_hours_per_week: 20 }, ["rentals"]], [CO, {}, { average_rental_property_management_hours_per_week: 25 }, ["rentals"]], [CO, WAGES[CO], { average_rental_property_management_hours_per_week: 19 }, []],
    [CO, WAGES[CO], { gifts_from_other_sources: 50 }, ["gifts"]], [CO, WAGES[CO], { gifts_from_other_sources: 0 }, []],
    // In their order, and at most two.
    [CO, WAGES[CO], { gifts_from_other_sources: 50, average_rental_property_management_hours_per_week: 25, ...SUPPORT }, ["support", "rentals"]],
    [CO, WAGES[CO], { total_medical_expenses: 200, gifts_from_other_sources: 50, ...CARE }, ["medical", "care"]],
  ] as Array<[string, Facts, Facts, string[]]>)("%s, %o and %o: %o", async (program, income, facts, wanted) => {
    const call = one(program, { ...income, ...facts });
    const result = await compute(call);
    expect(benefitOf(result)).toBeGreaterThan(0);
    expect(result.outputs).toEqual((await computeProgram({ ...call, program: getProgram(program)! })).outputs);
    const words = [...wanted.map((name) => SAYS[name]), ...(program === CO ? [CLOSING] : [])].join(" ");
    const [, under = ""] = givenLines([result.taken_as_given!]).split("tell me.\n\n");
    expect(under).toBe(words);
  }, 60_000);

  it("Colorado: the closing sentence goes with an amount only, comes last, and stands once", async () => {
    const [low, more] = [await compute(one(CO, WAGES[CO])), await compute(one(CO, { ...WAGES[CO], gifts_from_other_sources: 50 }))].map((result) => result.taken_as_given!);
    expect([low.closing, more.closing]).toEqual([CLOSING, CLOSING]);
    expect(givenLines([low, more])).toBe(`$120 takes as given: ${low.facts}.\n\n${more.result} takes as given: ${more.facts}. ${SAYS.gifts} If one of these is wrong, tell me.\n\n${CLOSING}`);
    expect(givenLines([low], (words) => words === CLOSING)).not.toContain(CLOSING);
    expect((await lookup("snap_net_income", one(CO, WAGES[CO]))).taken_as_given).not.toHaveProperty("closing");
    const nobody = await compute(one(CO, {}, { member_is_us_citizen: false }));
    expect([benefitOf(nobody), nobody.taken_as_given?.closing]).toEqual([0, undefined]);
    // A look-up of whether there is one has it too, and only after a yes.
    for (const [person, closing] of [[{}, CLOSING], [{ member_is_us_citizen: false }, undefined]] as const) expect((await lookup("snap_eligible", one(CO, WAGES[CO], person))).taken_as_given?.closing).toBe(closing);
    for (const program of [CA, NY]) expect((await compute(one(program, {}))).taken_as_given).not.toHaveProperty("closing");
  }, 60_000);

  it("goes by the full month in a first month", async () => {
    const FIRST = { household_initial_month: true };
    const SHARE = "snap_initial_month_prorated_allotment";
    for (const [facts, benefit, not_asked, notes] of [
      // A share that somebody states isn't used.
      [{ ...FIRST, [SHARE]: 100 }, 298, NOT_ASKED[CA], []],
      [{ ...FIRST, ...RENT, [SHARE]: 40 }, 88, NOT_ASKED[CA], [LINES.bills]],
      [{ ...FIRST, ...RENT }, 88, NOT_ASKED[CA], [LINES.bills]],
    ] as Array<[Facts, number | null, string, string[]]>) {
      const result = await compute(one(CA, facts));
      expect([benefitOf(result), ...added(result)], JSON.stringify(facts)).toEqual([benefit, not_asked, notes]);
    }
  }, 60_000);

  it("names the exemptions that a student's $0 takes as not given, and only those that nobody has spoken about", async () => {
    const student = { member_age: 20, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true };
    const [HOURS, STUDY] = ["at least 20 hours of paid work a week", "work-study"];
    const EARNED: Record<string, string> = { [CA]: "snap_gross_monthly_earned_income", [NY]: "snap_gross_monthly_earned_income", [CO]: "snap_countable_earned_income" };
    for (const program of [CA, NY, CO]) {
      for (const [person, given] of [
        [{}, `no exemption for students applies, such as ${HOURS}, ${STUDY} or a disability`], [{ member_weekly_work_hours: 5 }, `no exemption for students applies, such as ${STUDY} or a disability`],
        // Hours in a business of one's own say nothing about paid ones.
        [{ student_self_employment_hours_per_week: 5 }, `no exemption for students applies, such as ${HOURS}, ${STUDY} or a disability`],
        [{ student_participating_in_state_or_federally_financed_work_study: false }, `no exemption for students applies, such as ${HOURS} or a disability`], [{ snap_member_is_elderly_or_disabled: false }, `no exemption for students applies, such as ${HOURS} or ${STUDY}`],
        [{ member_weekly_work_hours: 5, student_participating_in_state_or_federally_financed_work_study: false, snap_member_is_elderly_or_disabled: false }, "no other exemption for students applies"],
      ] as Array<[Facts, string]>) {
        const call = one(program, {}, { ...student, ...person });
        const result = await compute(call);
        expect([program, benefitOf(result), ...added(result)], JSON.stringify(person)).toEqual([program, 0, given, [WHO_COUNTS]]);
        expect(added(await lookup("snap_eligible", call))[0]).toBe(given);
        // It goes with no other figure.
        expect(added(await lookup("snap_net_income", call))[0] ?? "").not.toContain("exemption");
      }
      // Nor beside a fact that can lift the student rule, where another one leaves the $0: an exemption was stated then.
      const PLACED = "person_assigned_to_or_placed_in_ihe_through_or_in_compliance_with_wioa_title_i_program";
      const NO_NUMBER = { member_refused_or_failed_to_provide_or_apply_for_ssn: true };
      if (program === NY) for (const [person, said] of [[NO_NUMBER, true], [{ ...NO_NUMBER, [PLACED]: true }, false]] as Array<[Facts, boolean]>) {
        const result = await compute(one(program, {}, { ...student, ...person }));
        expect([benefitOf(result), ...["exemption for students applies", WHO_COUNTS].map((words) => JSON.stringify(result).includes(words))], JSON.stringify(person)).toEqual([0, said, said]);
      }
      // Nor with anybody whom the student rule lets pass, also where the income leaves $0.
      for (const person of [{ member_age: 52 }, { member_age: 17 }, { student_paid_employment_hours_per_week: 25 }, { enrolled_at_least_half_time: false }, { member_receives_blindness_or_disability_benefits: true, snap_member_is_elderly_or_disabled: false }] as Facts[]) {
        for (const facts of [{}, { [EARNED[program]]: 4000 }] as Facts[]) expect(JSON.stringify(await compute(one(program, facts, { ...student, ...person }))), JSON.stringify([program, person, facts])).not.toContain("exemption for students");
      }
    }
  }, 120_000);

  it("says beside a student's $0 who counts in the household, a child first, and nowhere else", async () => {
    const student = { member_age: 20, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true };
    const OTHER = { member_age: 8, member_is_us_citizen: true };
    expect(WHO_COUNTS).toMatch(/^A child of yours under 22 who lives with you counts in your household, .* the answer can change\.$/);
    for (const program of [CA, NY, CO]) {
      const said = async (person: Facts, facts: Facts = {}) => (await compute(one(program, facts, { ...student, ...person }))) as Result;
      // Also for somebody who speaks of a child without counting it.
      for (const person of [{}, { member_age: 22 }, { member_weekly_work_hours: 5 }, { single_parent_enrolled_full_time_in_higher_education: true }, { responsible_for_care_of_dependent_child_under_twelve: true }] as Facts[]) {
        const result = await said(person);
        expect([program, benefitOf(result), added(result)[1]], JSON.stringify(person)).toEqual([program, 0, [WHO_COUNTS]]);
        // Once, as the last words of the answer.
        const line = givenLines([result.taken_as_given!]);
        expect(line.split(WHO_COUNTS)).toHaveLength(2);
        expect(line.endsWith(WHO_COUNTS)).toBe(true);
      }
      const call = one(program, {}, student);
      expect(added(await lookup("snap_eligible", call))[1]).toEqual([WHO_COUNTS]);
      // It goes with no other figure, with nobody whom the student rule lets in, and with no household of several.
      expect(JSON.stringify(await lookup("snap_net_income", call))).not.toContain(WHO_COUNTS);
      for (const person of [{ member_age: 52 }, { student_paid_employment_hours_per_week: 25 }, { enrolled_at_least_half_time: false }] as Facts[]) expect(JSON.stringify(await said(person)), JSON.stringify([program, person])).not.toContain(WHO_COUNTS);
      const two = { ...call, facts: { ...call.facts, household_size: 2 }, members: [...call.members!, { facts: OTHER }] };
      expect(JSON.stringify(await compute(two))).not.toContain(WHO_COUNTS);
    }
  }, 120_000);

  it("gives two students with the same facts a line each if the rules refuse one of them, and one line if they don't", async () => {
    const student = (person: Facts) => one(CA, {}, { enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, ...person });
    const [younger, older, oldest] = [await compute(student({ member_age: 49 })), await compute(student({ member_age: 50 })), await compute(student({ member_age: 52 }))];
    const { facts } = younger.taken_as_given!;
    expect([older, oldest].map((result) => result.taken_as_given!.facts)).toEqual([facts, facts]);
    const NONE = "no exemption for students applies, such as at least 20 hours of paid work a week, work-study or a disability";
    const wrong = "If one of these is wrong, tell me.";
    expect(givenLines([younger.taken_as_given!, older.taken_as_given!])).toBe(`$0 takes as given: ${facts}, ${NONE}. ${WHO_COUNTS}\n\n$298 takes as given: ${facts}, ${NOT_ASKED[CA]}. ${wrong}`);
    expect(givenLines([older.taken_as_given!, oldest.taken_as_given!])).toBe(`This takes as given: ${facts}, ${NOT_ASKED[CA]}. ${wrong}`);
    // Another figure of the same person stands with the benefit, and an exemption that somebody spoke about makes another line.
    const income = (await lookup("snap_net_income", student({ member_age: 49 }))).taken_as_given!;
    expect(givenLines([younger.taken_as_given!, income])).toBe(`This takes as given: ${facts}, ${NONE}. ${wrong}\n\n${WHO_COUNTS}`);
    const hours = (await compute(student({ member_age: 49, member_weekly_work_hours: 5 }))).taken_as_given!;
    expect(givenLines([younger.taken_as_given!, hours]).split("\n\n")).toHaveLength(3);
    expect(givenLines([younger.taken_as_given!, hours]).endsWith(`\n\n${WHO_COUNTS}`)).toBe(true);
  }, 60_000);

  it("names medical costs as given only where they're counted, and has the sentence on them beside costs over $35 that aren't", async () => {
    const [COSTS, CAN] = ["snap_total_medical_expenses", "household_entitled_to_excess_medical_deduction"];
    const PENSION = { household_shelter_costs_incurred: 800, [HEATING]: true };
    const ask: Record<string, string> = {
      [CA]: LINES.medical,
      [NY]: "If someone is 60 or older or has a disability, ask your local SNAP office about medical costs you pay yourself. Verified costs over $35 a month may increase your SNAP.",
      [CO]: "If someone is 60 or older or has a disability, ask your county office about medical costs you pay yourself. Verified costs over $35 a month may increase your SNAP.",
    };
    const income: Record<string, Facts> = { [CA]: { ...PENSION, snap_total_monthly_unearned_income: 1500 }, [NY]: { household_shelter_costs_incurred: 800, snap_total_monthly_unearned_income: 1200 }, [CO]: { household_shelter_costs_incurred: 800, retirement_disability_payments: 1200 } };
    for (const [program, facts, person, said, counted] of [
      ...[CA, NY].flatMap((slug) => [[slug, { [COSTS]: 36 }, OLDER, true, false], [slug, { [COSTS]: 200 }, OLDER, true, false], [slug, { [COSTS]: 600 }, OLDER, true, false], [slug, { [COSTS]: 200 }, {}, true, false], [slug, { [COSTS]: 35 }, OLDER, false, false], [slug, { [COSTS]: 200, [CAN]: true }, OLDER, false, true]]),
      [CA, { [COSTS]: 100, [CAN]: true }, OLDER, true, true], [NY, { [COSTS]: 100, [CAN]: true }, OLDER, false, true],
      [CO, { total_medical_expenses: 200 }, OLDER, false, true], [CO, { total_medical_expenses: 200 }, { member_receives_blindness_or_disability_benefits: true, snap_member_is_elderly_or_disabled: false }, true, false], [CO, {}, {}, false, false],
    ] as Array<[string, Facts, Facts, boolean, boolean]>) {
      const about = JSON.stringify([program, facts, person]);
      const call = one(program, { ...income[program], ...facts }, person);
      const result = await compute(call);
      const without = await compute(one(program, income[program], person));
      expect([result.taken_as_given!.facts.includes("a month in medical costs"), (benefitOf(result) as number) > (benefitOf(without) as number)], about).toEqual([counted, counted]);
      expect(result.taken_as_given!.facts, about).not.toMatch(Object.keys(facts).length > 0 ? /or medical costs/ : /\$\d+ a month in medical costs/);
      expect(givenLines([result.taken_as_given!]).includes(ask[program]), about).toBe(said);
    }
    // Not beside the most that a household can get.
    expect(added(await compute(one(NY, { [COSTS]: 200 }, OLDER)))[1]).toEqual([]);
  }, 60_000);

  it("stands with no $0 of somebody alone who can't get SNAP", async () => {
    const TWICE = "household_contains_individual_participating_in_more_than_one_household_or_project_area";
    for (const program of [CA, NY]) {
      for (const [facts, person] of [[{}, { member_is_us_citizen: false }], [{}, { member_refused_or_failed_to_provide_or_apply_for_ssn: true }], [{ [TWICE]: true }, {}]] as Array<[Facts, Facts]>) {
        const result = await compute(one(program, { ...RENT, ...facts }, person));
        expect([benefitOf(result), ...added(result)], JSON.stringify([facts, person])).toEqual([0, undefined, []]);
      }
    }
    const barred = await compute(one(CA, { snap_total_monthly_unearned_income: 5000 }, { member_is_fleeing_felon: true }));
    expect([benefitOf(barred), ...added(barred)]).toEqual([0, undefined, []]);
    // Where a fact leaves the rules' answer, it leaves what goes with it.
    const over = await compute(one(CA, RENT, { member_disqualified_for_intentional_program_violation: true, disqualification_period_has_ended: true }));
    expect([benefitOf(over), ...added(over)]).toEqual([88, NOT_ASKED[CA], [LINES.bills]]);
    // A $0 that comes from the income keeps them too: the barred member only closes the higher income limit.
    const rich = await compute(one(CA, { ...RENT, snap_total_monthly_unearned_income: 5000 }, { member_disqualified_for_intentional_program_violation: true, disqualification_period_has_ended: true }));
    expect([benefitOf(rich), ...added(rich)]).toEqual([0, NOT_ASKED[CA], [LINES.bills]]);
  }, 60_000);
});

describe("the lines for California and New York", () => {
  it("have sentences for the benefit only, and what is taken as given for every result", () => {
    const lines = [{ when: () => true, given: "x" }, ...["A.", "B."].map((under) => ({ when: () => true, under })), { when: () => true, given: "y" }];
    expect(withLines(lines, "snap_benefit", 88)).toEqual({ sentences: ["A.", "B."], not_asked: "x, y" });
    for (const [name, value] of [["snap_benefit", null], ["snap_benefit", undefined], ["snap_net_income", 700]] as const) {
      expect(withLines(lines, name, value)).toEqual({ sentences: [], not_asked: "x, y" });
    }
  });

  it("stand once at the end if they fit every amount, beside those that they fit otherwise, and at most two in an answer", () => {
    const { bills, older, homeless, medical } = LINES;
    const one = (result: string, facts: string, ...sentences: string[]): Given => ({ result, facts, ...(sentences.length > 0 && { sentences }) });
    const wrong = "If one of these is wrong, tell me.";
    const [low, more, maximum] = [one("$80", "A", bills), one("$60", "B", bills), one("$298", "C")];
    expect(givenLines([low])).toBe(`This takes as given: A. ${wrong}

${bills}`);
    expect(givenLines([low, one("Snap net income ($900)", "A"), low])).toBe(`This takes as given: A. ${wrong}

${bills}`);
    expect(givenLines([low, more])).toBe(`$80 takes as given: A.

$60 takes as given: B. ${wrong}

${bills}`);
    expect(givenLines([low, maximum, more])).toBe(`$80 takes as given: A. ${bills}

$298 takes as given: C.

$60 takes as given: B. ${bills} ${wrong}`);
    // At most two, in their order, whatever amount they fit.
    expect(givenLines([one("$80", "A", homeless, medical), one("$60", "B", bills, medical)])).toBe(`$80 takes as given: A. ${homeless}

$60 takes as given: B. ${bills} ${wrong}`);
    // Medical costs that aren't counted go before the energy assistance.
    expect(givenLines([one("$80", "A", older, medical, bills)])).toBe(`This takes as given: A. ${wrong}

${bills} ${medical}`);
    expect(givenLines([one("$80", "A", bills, older), more])).toBe(`$80 takes as given: A. ${older}

$60 takes as given: B. ${wrong}

${bills}`);
    // Colorado's stay beside their line, and count.
    const colorado: Given = { result: "$99", facts: "CO", printed_notes: [LAND] };
    expect(givenLines([colorado, one("$80", "A", bills, older)])).toBe(`$99 takes as given: CO. ${LAND}

$80 takes as given: A. ${bills} ${wrong}`);
    expect(givenLines([{ ...colorado, printed_notes: [LAND, HOME] }, low])).toBe(`$99 takes as given: CO. ${LAND} ${HOME}

$80 takes as given: A. ${wrong}`);
  });

  it("name amounts that the check on figures knows, and no others beside them", () => {
    const result = { taken_as_given: { result: "$88", facts: "A", sentences: Object.values(LINES) } };
    expect(checkGrounding(Object.values(LINES).join(" "), [result], "")).toMatchObject({ stated: [35], invented: [], grounded: true });
    expect(checkGrounding("$1,234", [result], "").invented).toEqual([1234]);
  });

  it("add to the line on the facts once", () => {
    const [benefit, other]: Given[] = [{ result: "$80", facts: "A", not_asked: "x" }, { result: "$99", facts: "B", not_asked: "x" }];
    const figure: Given = { result: "Snap net income ($900)", facts: "A" };
    for (const given of [[benefit], [benefit, benefit], [benefit, figure], [figure, benefit]]) expect(givenLines(given)).toBe("This takes as given: A, x. If one of these is wrong, tell me.");
    expect(givenLines([figure])).toBe("This takes as given: A. If one of these is wrong, tell me.");
    expect(givenLines([benefit, other, figure])).toBe("$80 and Snap net income ($900) takes as given: A, x.\n\n$99 takes as given: B, x. If one of these is wrong, tell me.");
  });
});

describe("the sentences under a result", () => {
  const [a, b, plain]: Given[] = [{ result: "$80", facts: "A", printed_notes: [LAND] }, { result: "$99", facts: "B", printed_notes: [LAND] }, { result: "Snap net income ($900)", facts: "A" }];
  const answer = async (words: string, ...given: Given[]) => {
    const parts = [
      ...given.flatMap((taken_as_given) => [{ type: "tool-result", toolName: "compute", args: { program: CO }, result: { outputs: [], taken_as_given } }]),
      { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: words }, { type: "step-finish", finishReason: "stop" }, { type: "finish" },
    ];
    const stream = answerStream([{ role: "user", text: "SNAP in Colorado?" }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    let all = "";
    for (let next = await reader.read(); !next.done; next = await reader.read()) if (next.value.type === "text-delta") all += next.value.textDelta;
    return all;
  };

  it("come last with one line of facts, and each beside its line with several", () => {
    expect(givenLines([a, plain, a])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\n${LAND}`);
    expect(givenLines([{ ...a, printed_notes: [LAND, HOME] }])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\n${LAND} ${HOME}`);
    expect(givenLines([a, { ...b, printed_notes: undefined }])).toBe(`$80 takes as given: A. ${LAND}\n\n$99 takes as given: B. If one of these is wrong, tell me.`);
    expect(givenLines([plain])).toBe("This takes as given: A. If one of these is wrong, tell me.");
  });

  it("stand once for one result, also in bold by the assistant, and for each of two", async () => {
    const bold = LAND.replace("one of the two", "**one of the two**").replace("answer may", "answer\n\nmay");
    expect(await answer("**$80.**", a)).toBe(`**$80.**\n\n${givenLines([a])}`);
    for (const words of [LAND, bold]) expect(await answer(`**$80.** ${words}`, a)).toBe(`**$80.** ${words}\n\nThis takes as given: A. If one of these is wrong, tell me.`);
    expect(await answer(`**$80 or $99.** ${bold}`, a, b)).toBe(`**$80 or $99.** ${bold}\n\n${givenLines([a, b])}`);
    expect(givenLines([a, b]).split(LAND)).toHaveLength(3);
    // California's: once at the end, unless the assistant wrote it.
    const [low, more]: Given[] = [{ result: "$80", facts: "A", sentences: [LINES.bills] }, { result: "$60", facts: "B", sentences: [LINES.bills] }];
    for (const given of [[low], [low, more]]) {
      const lines = givenLines(given, () => true);
      expect(await answer("**Done.**", ...given)).toBe(`**Done.**

${lines}

${LINES.bills}`);
      expect(await answer(`**Done.** ${LINES.bills}`, ...given)).toBe(`**Done.** ${LINES.bills}

${lines}`);
    }
  });
});

describe("the hints at the inputs", () => {
  it("belong to inputs that the assistant is shown, and come with those only", () => {
    const hints = CATALOG_OVERLAY[CO].hints!;
    const shown = Object.values(getProgram(CO)!.inputs).flat().filter((slot) => !slot.aux).map((slot) => slot.name);
    expect(shown).toEqual(expect.arrayContaining(Object.keys(hints)));
    expect(describeProgramPayload(getProgram(CO)!)).toMatchObject({ input_hints: hints });
    // In California and New York they belong to the facts that no rule reads.
    for (const program of [CA, NY]) expect(describeProgramPayload(getProgram(program)!)).toMatchObject({ input_hints: Object.fromEntries(ADDED_FACTS[program].map(({ name, means }) => [name, means])) });
    expect(describeProgramPayload(getProgram(CO)!, "sewer")).toMatchObject({ input_hints: { household_pays_sewer_utility_cost: "A septic tank counts like sewer." } });
    expect(Object.keys((describeProgramPayload(getProgram(CO)!, "sewer") as { input_hints: object }).input_hints)).toHaveLength(1);
    expect(describeProgramPayload(getProgram("us-fiit")!)).not.toHaveProperty("input_hints");
  });
});
