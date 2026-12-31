import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { getProgram } from "./catalog";
import { buildSystemPrompt } from "./prompts";
import { runCompiled, type ExecutionRequest } from "./engine";
import { buildRequest, type BuildOptions, type Facts } from "./request-builder";
import { givenLines, takenAsGiven, type Given } from "./snap-given";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));

const ELDERLY = "snap_member_is_elderly_or_disabled";
const SAVINGS = { "us-ca-snap": "snap_countable_financial_resources", "us-co-snap": "liquid_resource_current_redemption_rate", "us-ny-snap": "snap_countable_financial_resources" } as const;
const EARNED = { "us-ca-snap": "snap_gross_monthly_earned_income", "us-co-snap": "snap_countable_earned_income", "us-ny-snap": "snap_gross_monthly_earned_income" } as const;
const slugs = Object.keys(SAVINGS) as Array<keyof typeof SAVINGS>;
const options = (slug: string, facts: Facts = {}, members?: Facts[]): BuildOptions => ({
  program: getProgram(slug)!, facts: { ...(members && { household_size: members.length }), ...facts }, members: members?.map((m) => ({ facts: m })),
});
const line = (...args: Parameters<typeof options>) => takenAsGiven(options(...args));
/** What the request sends for an input, by entity. The builder also sets the
 *  first member's facts on the household, where they count for nobody. */
const sentIn = (request: ExecutionRequest, slot: string) =>
  Object.fromEntries(request.dataset.inputs.filter((i) => i.name.endsWith(`#input.${slot}`)).map((i) => [i.entity_id, i.value.value]));

const PEOPLE = "nobody is 60 or over or disabled, everybody is a U.S. citizen, everybody has a Social Security number, nobody is in college";
const NOTHING = "earnings, other income, rent or mortgage, savings, child care, child support paid or medical costs";

describe("what a SNAP result took as given", () => {
  it("names every default when the model sent nothing", () => {
    expect(line("us-ca-snap")).toBe(`you live in California, 1 person, no heating or cooling paid separately, ${PEOPLE}, no ${NOTHING}, the work rules are met`);
    expect(line("us-co-snap")).toBe(`you live in Colorado, 1 person, no heating or cooling paid separately, ${PEOPLE}, no ${NOTHING}, the work rules are met`);
    expect(line("us-ny-snap")).toBe(
      `you live in New York City, 1 person, no heating or cooling paid separately, ${PEOPLE}, no ${NOTHING}, the work rules are met, nobody gets cash assistance or SSI`
    );
  });

  it("names each fact with its value once it is sent", () => {
    for (const slug of slugs) {
      const full = line(slug, { [SAVINGS[slug]]: 1500, [EARNED[slug]]: 1800, household_shelter_costs_incurred: 900 }, [{ member_age: 40 }, { member_age: 70, [ELDERLY]: true }, { member_age: 8 }]);
      for (const part of ["3 people", "$1,800 a month in earnings, before personal taxes and payroll deductions, $900 a month in rent or mortgage", "$1,500 in savings", "1 person is 60 or over or disabled"]) {
        expect(full, slug).toContain(part);
      }
      expect(full.slice(full.lastIndexOf(", no "))).not.toMatch(/earnings|rent|savings/);
    }
    expect(line("us-ca-snap", {
      snap_total_monthly_unearned_income: 300, snap_allowable_monthly_dependent_care_expenses: 200,
      snap_allowable_monthly_child_support_payments: 100, snap_total_medical_expenses: 50, household_entitled_to_excess_medical_deduction: true, household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage: true,
    })).toBe(
      "you live in California, 1 person, $300 a month in other income, $200 a month in child care, $100 a month in child support paid, " +
      `$50 a month in medical costs, heating or cooling paid separately, ${PEOPLE}, household entitled to excess medical deduction: yes, no earnings, rent or mortgage or savings, the work rules are met`
    );
  });

  it("heating or cooling is one fact in each State, and the model is told that either is enough", () => {
    const HEATING = { "us-ca-snap": "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage", "us-co-snap": "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage", "us-ny-snap": "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage" };
    for (const slug of slugs) {
      expect(line(slug, { [HEATING[slug]]: true }), slug).toContain(", heating or cooling paid separately, ");
      expect(line(slug, { [HEATING[slug]]: false }), slug).toContain(", no heating or cooling paid separately, ");
    }
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("Heating or cooling: either one, paid separately from the rent or mortgage, makes the State's fact on heating and cooling costs true.");
    expect(prompt).toContain("Earnings from a job are those before taxes and payroll deductions; if the user gives only take-home pay, ask for the amount before them. Earnings from self-employment are what's left after the costs of the business, before personal taxes: 0 if it makes a loss, except for a farm that takes in $1,000 or more a year. Then say that this calculation doesn't have that and that the local SNAP office can work it out.");
  });

  it("says where in New York, and that somebody doesn't live in the State", () => {
    const CITY = "household_resides_in_new_york_city";
    const NASSAU = "household_resides_in_nassau_or_suffolk_county";
    expect(line("us-ny-snap", { [CITY]: false })).toMatch(/^you live in New York State outside New York City, Nassau and Suffolk, /);
    expect(line("us-ny-snap", { [CITY]: false, [NASSAU]: true })).toMatch(/^you live in Nassau or Suffolk County, /);
    expect(line("us-ny-snap", { [NASSAU]: true })).toMatch(/^you live in New York City and Nassau or Suffolk County, /);
    for (const [slug, state] of [["us-ca-snap", "California"], ["us-co-snap", "Colorado"], ["us-ny-snap", "New York"]] as const) {
      expect(line(slug, { household_lives_in_application_state: false })).toMatch(new RegExp(`^you don't live in ${state}, `));
    }
  });

  it("counts the people a fact holds for, from the members' own facts", () => {
    for (const slug of slugs) {
      expect(line(slug, { [ELDERLY]: false }, [{ [ELDERLY]: true }, {}, {}])).toContain("1 person is 60 or over or disabled");
      expect(line(slug, { [ELDERLY]: true }, [{ [ELDERLY]: false }, {}, {}])).toContain("2 people: each is 60 or over or disabled");
      expect(line(slug, {}, [{ [ELDERLY]: true }, { [ELDERLY]: true }])).toContain("everybody is 60 or over or disabled");
      expect(line(slug, {}, [{ [ELDERLY]: true }])).toContain("the person is 60 or over or disabled");
      expect(line(slug, {}, [{}, { member_is_us_citizen: false, member_is_refugee: true }])).toContain("1 person isn't a U.S. citizen");
      expect(line(slug, {}, [{ member_is_us_citizen: false }])).toContain("the person isn't a U.S. citizen");
      expect(line(slug, {}, [{}, { member_refused_or_failed_to_provide_or_apply_for_ssn: true }])).toContain("1 person has no Social Security number");
      expect(line(slug, {}, [{}, { enrolled_in_college_or_university_degree_program: true }])).toContain("1 person is in college");
    }
  });

  it("doesn't say that nobody is disabled beside a disability, a benefit for one or being unfit for work, in any words", () => {
    const [NOBODY, COUNTED] = ["nobody is 60 or over or disabled", "nobody is counted as 60 or over or disabled for the income, savings and shelter rules"];
    const said: Record<string, string[]> = {
      "us-ca-snap": ["household_includes_elderly_or_disabled_member", "vehicle_necessary_for_transport_of_physically_disabled_household_member", "member_is_ssi_recipient_in_cash_out_state"],
      "us-ny-snap": ["household_includes_elderly_or_disabled_member", "member_receives_family_assistance_nonemergency_safety_net_or_ssi_benefits"],
      "us-co-snap": ["person_has_disability", "person_is_blind", "household_includes_person_aged_sixty_or_older", "person_receives_ssi_with_no_colorado_supplemental_payment", "person_unable_to_maintain_employment"],
    };
    for (const slug of slugs) {
      const person = new Set(getProgram(slug)!.inputs.Person.map(({ name }) => name));
      const lines = (fact: string, value: boolean) => (person.has(fact) ? [line(slug, {}, [{ [fact]: value }]), line(slug, {}, [{}, { [fact]: value }])] : [line(slug, { [fact]: value }), line(slug, { [fact]: value }, [{}, {}])]);
      for (const fact of ["member_receives_blindness_or_disability_benefits", "member_physically_or_mentally_unfit_for_employment", "student_physically_or_mentally_unfit", ...said[slug]]) {
        // What it says of the others stands.
        for (const text of lines(fact, true)) expect([text.includes(NOBODY), text.includes(COUNTED), text.includes("nobody is in college")], `${slug} ${fact}`).toEqual([false, true, true]);
        for (const text of lines(fact, false)) expect(text, `${slug} ${fact}`).toContain(NOBODY);
      }
      // Caring for somebody, or no SSI, says nothing of the kind.
      for (const fact of ["member_responsible_for_dependent_child_under_six_or_incapacitated_person", ...(slug === "us-co-snap" ? ["household_entitled_to_medicaid_only_without_tanf_title_iv_a_or_ssi"] : [])]) for (const text of lines(fact, true)) expect(text, `${slug} ${fact}`).toContain(NOBODY);
    }
    // An amount that may be a retirement pension leaves it in sight.
    expect(line("us-co-snap", { retirement_disability_payments: 900 })).toContain(NOBODY);
  });

  it("names the immigration facts sent for somebody who isn't a citizen, and what was sent on work and cash assistance", () => {
    const refugee = { member_is_us_citizen: false, member_is_refugee: true };
    for (const slug of slugs) {
      expect(line(slug, {}, [refugee])).toContain("the person isn't a U.S. citizen: refugee (five years in that status: no), ");
      expect(line(slug, {}, [{}, { member_is_us_citizen: false, member_is_lawful_permanent_resident: true, qualified_alien_five_year_status_period_met: true }]))
        .toContain("1 person isn't a U.S. citizen: lawful permanent resident (five years in that status: yes), ");
      expect(line(slug, {}, [{ member_is_us_citizen: false }, refugee]))
        .toContain("nobody is a U.S. citizen: no immigration status given (five years in that status: no); refugee (five years in that status: no), ");
      for (const [facts, said] of [
        [{ snap_abawd_countable_months_in_three_year_period: 3 }, /, 3 months already used without meeting the work rule/],
        [{ snap_abawd_countable_months_in_three_year_period: 1 }, /, 1 month already used without meeting the work rule/],
        [{ member_registered_for_work_or_registered_by_state: false }, /, member registered for work or registered by state: no/],
        [{ member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause: true }, /, member voluntarily quit or reduced work .*: yes/],
      ] as Array<[Facts, RegExp]>) {
        for (const members of [[facts], [{}, facts]]) {
          expect(line(slug, {}, members)).toMatch(said);
          expect(line(slug, {}, members)).not.toContain("the work rules are met");
        }
      }
      // Hours of work speak for the rule.
      expect(line(slug, {}, [{ member_age: 30, member_weekly_work_hours: 30 }])).toContain("the work rules are met");
    }
    const ssi = { member_receives_family_assistance_nonemergency_safety_net_or_ssi_benefits: true };
    expect(line("us-ny-snap", {}, [{}, ssi])).toMatch(/, 1 person gets cash assistance or SSI$/);
    expect(line("us-ny-snap", {}, [ssi, ssi])).toMatch(/, 2 people get cash assistance or SSI$/);
  });

  it("names Colorado's child support once, as money", () => {
    const [average, estimated] = ["average_monthly_child_support_paid", "estimated_monthly_child_support_paid"];
    for (const facts of [{ [average]: 300 }, { [estimated]: 300 }, { [average]: 300, [estimated]: 300 }]) {
      const text = line("us-co-snap", facts);
      expect(text).toContain("$300 a month in child support paid");
      expect(text.match(/child support/g)).toHaveLength(1);
    }
    expect(line("us-co-snap", { [average]: 300, [estimated]: 200 })).toMatch(/\$300 a month in child support paid.*child support paid: \$200/);
  });

  it("names whatever else was sent in place of its default", () => {
    expect(line("us-co-snap", { retirement_disability_payments: 900 })).toContain("payments: $900");
    expect(line("us-co-snap", { retirement_disability_payments: 900 })).not.toContain("other income");
    expect(line("us-co-snap", { other_household_resource_value: 5000 })).toContain("resource value: $5,000");
    // What is owed comes off the savings.
    expect(line("us-co-snap", { liquid_resource_current_redemption_rate: 5000, liquid_resource_encumbrances: 2000 })).toContain("$3,000 in savings");
    expect(line("us-ny-snap", { all_household_members_experiencing_homelessness: true })).toMatch(/homelessness: yes/);
    // Set by the builder from the earnings: no fact of the visitor's.
    expect(line("us-ny-snap", { snap_gross_monthly_earned_income: 1800 })).not.toMatch(/: yes/);
  });

  it("holds the values the engine gets, for any amounts and any mix of people", () => {
    const money = fc.oneof(fc.integer({ min: 0, max: 1_000_000 }), fc.constantFrom(500.75, 0.4, 1234.5));
    fc.assert(fc.property(fc.constantFrom(...slugs), money, money, money, fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), (slug, savings, earned, rent, elderly) => {
      const given = options(slug, { [SAVINGS[slug]]: savings, [EARNED[slug]]: earned, household_shelter_costs_incurred: rent }, elderly.map((is) => ({ [ELDERLY]: is })));
      const { request } = buildRequest(given);
      const text = takenAsGiven(given);
      const used = (slot: string) => Number(sentIn(request, slot)["household:1"]);
      const shown = (n: number) => `$${n.toLocaleString("en-US", Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      for (const [slot, some, none] of [[SAVINGS[slug], "in savings", "savings"], [EARNED[slug], "a month in earnings, before personal taxes and payroll deductions,", "earnings"], ["household_shelter_costs_incurred", "a month in rent or mortgage", "rent or mortgage"]]) {
        if (used(slot) === 0) expect(text.slice(text.lastIndexOf(", no "))).toContain(none);
        else expect(text).toContain(`${shown(used(slot))} ${some}`);
      }
      expect(text).toContain(elderly.length === 1 ? "1 person" : `${elderly.length} people`);
      const over = Object.entries(sentIn(request, ELDERLY)).filter(([id, v]) => id.startsWith("person:") && v === true).length;
      expect(over).toBe(elderly.filter(Boolean).length);
      if (over === 0) expect(text).toContain("nobody is 60 or over or disabled");
      else expect(text).not.toContain("nobody is 60 or over or disabled");
    }), { numRuns: 60 });
  });
});

describe("the tools", () => {
  const tools = createTools();
  const context = { toolCallId: "snap-given-test", messages: [] };
  type Result = { taken_as_given?: Given };

  it("return it with every SNAP result, as the main calculation was sent, and with no other", async () => {
    for (const slug of slugs) {
      const facts = { household_size: 2, [SAVINGS[slug]]: 700 };
      const compute = (await tools.compute.execute!({ program: slug, facts }, context)) as Result;
      expect(compute.taken_as_given?.facts, slug).toBe(line(slug, facts));
      for (const output of ["snap_benefit", "snap_eligible", "snap_net_income"]) {
        const looked = (await tools.lookup_value.execute!({ program: slug, output, facts }, context)) as Result;
        expect(looked.taken_as_given?.facts, `${slug} ${output}`).toBe(line(slug, facts));
      }
      expect(await tools.lookup_value.execute!({ program: slug, output: "snap_maximum_allotment", facts }, context)).not.toHaveProperty("taken_as_given");
      const [, request] = vi.mocked(runCompiled).mock.calls.find(([program]) => program === slug)!;
      expect(sentIn(request, SAVINGS[slug])["household:1"]).toBe(700);
    }
    expect(await tools.compute.execute!({ program: "us-fiit" }, context)).not.toHaveProperty("taken_as_given");
  }, 60_000);
});

describe("the line under an answer", () => {
  it("stands once for one set of facts, and once for each when they differ", () => {
    expect(givenLines([])).toBe("");
    expect(givenLines([{ result: "$571", facts: "A" }, { result: "Snap net income ($900)", facts: "A" }])).toBe("This takes as given: A. If one of these is wrong, tell me.");
    expect(givenLines([{ result: "$571", facts: "A" }, { result: "$646", facts: "B" }, { result: "$571", facts: "A" }])).toBe(
      "$571 takes as given: A.\n\n$646 takes as given: B. If one of these is wrong, tell me."
    );
    // Two people with the same facts who differ in what is said of a student's exemptions.
    const [refused, let_through] = [{ result: "$0", facts: "A", not_asked: "none", student: "none" }, { result: "$298", facts: "A" }];
    expect(givenLines([refused, let_through])).toBe("$0 takes as given: A, none.\n\n$298 takes as given: A. If one of these is wrong, tell me.");
    expect(givenLines([{ ...refused, not_asked: undefined }, let_through])).toBe("This takes as given: A. If one of these is wrong, tell me.");
  });
});
