/** Results that rest on a number which the release doesn't have: no value for
 *  them, and everything else of the same call as it is. The mixed questions are
 *  tested through the chat's own route (paused-answer.test.ts).
 *
 *  When a number for cash assistance is in the release: `bun run
 *  missing-numbers`, delete the empty list with its entry in missing-number.ts,
 *  and the State's cases here and in paused-answer.test.ts. */
import { describe, expect, it } from "vitest";

import { compiledRules, hostedOnly, restingOn } from "../../scripts/missing-numbers";
import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import lists from "./missing-number-outputs.json";
import { withholdMissing } from "./missing-number";
import { computeProgram as calculate, type Facts, type ShapedOutput, type ShapedResult } from "./request-builder";
import { createTools, type ProvenanceAnnotation } from "./tools";
import { takenAsGiven } from "./snap-given";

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
const reason = (result: Result) => result.applied.disclosures.filter((text) => text.startsWith("Axiom can't calculate cash assistance in "));

const [AZ, CT, DE] = ["us-az-tanf", "us-ct-tanf", "us-de-tanf"];
const BASE_YEAR = "federal_poverty_level_for_payment_standard_base_year";
const CURRENT = "current_federal_poverty_level_for_caretaker_relative_family_size";
const REGISTERED = "all_members_of_caretaker_relative_family_registered_to_case";
const PARENT = {
  [REGISTERED]: true,
  caretaker_relative_is_parent_or_nonparent_caretaker_relative_applying_for_self_and_child: true,
};
const EARNS_500 = { total_gross_earnings: 500, ct_tfa_countable_income_at_application: 500 };
const HOUSED = { family_living_in_subsidized_housing: true };

it("names inputs that the rules have, with a default that isn't an answer", () => {
  for (const [slug, inputs] of Object.entries(lists)) {
    const slots = Object.values(getProgram(slug)!.inputs).flat();
    for (const [input, outputs] of Object.entries(inputs)) {
      expect(slots.find((slot) => slot.name === input)?.default, `${slug} ${input}`).toBe(input === "participating_members" ? 1 : 0);
      expect(outputs.length, `${slug} ${input}`).toBeGreaterThan(0);
    }
  }
});

it("leaves SNAP's first month as it is where nothing from the engine shows that the household is eligible", () => {
  const program = getProgram("us-ca-snap")!;
  const result = { outputs: [{ name: "snap_benefit", value: 0 }], applied: { notes: [], disclosures: [] }, provenance: {} } as unknown as ShapedResult;
  expect(withholdMissing({ program, facts: { household_initial_month: true } }, result)).toBe(result);
});

describe.skipIf(!hasEngine)("on the compiled rules", () => {
  // With the hosted engine alone there are no compiled rules to read.
  it.skipIf(hostedOnly(Object.keys(lists)))("lists exactly the outputs that rest on each number", () => {
    for (const [slug, inputs] of Object.entries(lists)) {
      for (const [input, outputs] of Object.entries(inputs)) expect(outputs, `${slug} ${input}`).toEqual(restingOn(compiledRules(slug), input));
    }
  });

  it("gives no value to those, and every other output as calculated, in a calculation as in a lookup", async () => {
    for (const [slug, facts] of [[AZ, PARENT], [CT, { ...EARNS_500, ...HOUSED }], [DE, { assistance_unit_member_count: 3, household_has_minor_or_pregnant_member: true }]] as const) {
      const program = getProgram(slug)!;
      const resting = new Set(Object.values(lists[slug as keyof typeof lists]).flat());
      const names = program.outputs.map((o) => o.name);
      const { result, provenance } = await run("compute", { program: slug, facts, extra_outputs: names });
      const live = await calculate({ program, period, facts, extraOutputs: names });
      expect(result.outputs!.map((o) => o.name), slug).toEqual(live.outputs.map((o) => o.name));
      for (const output of live.outputs) {
        const now = outputOf(result, output.name)!;
        if (resting.has(output.name)) {
          expect(now.value, output.name).toBeNull();
          for (const why of ["requires", "requires_any", "failed_because", "zero_because"]) expect(now, output.name).not.toHaveProperty(why);
        } else expect(now, output.name).toEqual(output);
        const looked = await look(slug, output.name, facts);
        expect(looked.value, output.name).toBe(resting.has(output.name) ? null : (await calculate({ program, period, facts, outputsOverride: [output.name] })).outputs.find((o) => o.name === output.name)!.value);
        expect(looked.not_calculated?.outputs, output.name).toEqual(resting.has(output.name) ? [output.name] : undefined);
      }
      expect(Object.keys(provenance).filter((name) => resting.has(name)), slug).toEqual([]);
      expect(new Set(result.not_calculated!.outputs), slug).toEqual(resting);
      expect(reason(result), slug).toHaveLength(1);
      expect(result.applied.notes.join("\n"), slug).not.toMatch(/\$0/);
    }
  }, 60_000);

  it("Connecticut: $6,001 in savings gives the savings limit, and nothing that rests on the poverty level", async () => {
    const result = await compute(CT, { ...EARNS_500, family_assets: 6_001 }, "temporary_family_assistance_standard_of_need");
    expect(outputOf(result, "ct_tfa_resources_eligible")).toMatchObject({ value: "not_holds", requires: [{ slot: "family_assets", op: "lte", value: 6000 }] });
    for (const name of ["ct_tfa", "ct_tfa_eligible", "ct_tfa_income_eligible", "ct_tfa_need_standard", "ct_tfa_payment_standard", "temporary_family_assistance_standard_of_need"]) {
      expect(outputOf(result, name)?.value, name).toBeNull();
    }
    expect(reason(result)).toEqual(["Axiom can't calculate cash assistance in Connecticut yet. The need standard is 55 percent of the poverty level, and Axiom's rules don't have that number. The State's cash assistance office can say whether a family qualifies and for how much."]);
  });

  it("gives what doesn't rest on the number beside what does, and speaks only of the latter", async () => {
    const leaving = await compute(CT, { family_leaving_assistance_at_sixty_month_limit: true }, "exit_interview_required");
    expect(outputOf(leaving, "exit_interview_required")?.value).toBe("holds");
    expect(leaving.not_calculated!.outputs).toContain("ct_tfa");
    expect(leaving.not_calculated!.outputs).not.toContain("exit_interview_required");
    const table = await compute(DE, { assistance_unit_member_count: 3, household_has_minor_or_pregnant_member: true }, "de_tanf_payment_standard");
    expect([outputOf(table, "de_tanf_annual_benefit")?.value, outputOf(table, "de_tanf_payment_standard")?.value]).toEqual([null, 338]);
    expect(table.not_calculated!.outputs).toEqual(["de_tanf_annual_benefit"]);
    for (const [program, output, facts, value] of [
      [CT, "exit_interview_required", { family_leaving_assistance_at_thirty_six_month_limit: true }, "holds"], [CT, "asset_eligibility", { family_assets: 6_001 }, "not_holds"],
      [AZ, "cost_of_employment_deduction", { participant_is_in_needy_family: true, participant_is_employed: true }, 90],
    ] as const) {
      const looked = await look(program, output, facts);
      expect(looked.value, output).toBe(value);
      expect(looked, output).not.toHaveProperty("not_calculated");
      expect(reason(looked), output).toEqual([]);
    }
  });

  it("Arizona: keeps \"not eligible\" and $0 for a family stated as not registered to the case, but not the payment standard or the income limit", async () => {
    const program = getProgram(AZ)!;
    const settled = ["az_tanf", "az_tanf_payable", "az_tanf_prospectively_eligible", "az_tanf_eligible_no_pay"];
    const open = ["az_tanf_payment_standard", "ca_annual_payment_standard", "ca_needy_family_income_limit", "ca_payment_standard_test_met"];
    const extraOutputs = [...settled, ...open];
    for (const facts of [
      { ...PARENT, [REGISTERED]: false }, { ...PARENT, [REGISTERED]: false, gross_countable_income: 3_595 },
      { adult_caretaker_is_nonparent_caretaker_relative_applying_for_child_only: true, [REGISTERED]: false }, { ...PARENT, kinship_foster_care_case: true, [REGISTERED]: false },
    ] as Facts[]) {
      const live = await calculate({ program, period, facts, extraOutputs });
      const known = await calculate({ program, period, facts: { ...facts, [BASE_YEAR]: 100_000, [CURRENT]: 25_000 }, extraOutputs });
      const valueIn = (outputs: ShapedOutput[], name: string) => outputs.find((o) => o.name === name)?.value;
      const result = await compute(AZ, facts, ...extraOutputs);
      for (const name of settled) {
        expect(valueIn(result.outputs!, name), name).toBe(name === "az_tanf" ? 0 : "not_holds");
        expect(outputOf(result, name), name).toEqual(live.outputs.find((o) => o.name === name));
        // Whatever the numbers are.
        expect(valueIn(known.outputs, name), name).toBe(valueIn(live.outputs, name));
        const looked = await look(AZ, name, facts);
        expect([looked.value, looked.not_calculated, reason(looked)], name).toEqual([valueIn(live.outputs, name), undefined, []]);
      }
      for (const name of open) {
        expect(valueIn(known.outputs, name), name).not.toBe(valueIn(live.outputs, name));
        expect(outputOf(result, name)?.value, name).toBeNull();
      }
      expect(new Set(result.not_calculated!.outputs)).toEqual(new Set(open));
      const usual = await compute(AZ, facts);
      expect(usual.not_calculated!.outputs).toEqual(["az_tanf_payment_standard"]);
      expect(usual.not_calculated!.hint).toContain("The other outputs hold: answer with those.");
      expect(usual.applied.disclosures).toContain(
        "Axiom can't calculate this part of Arizona's cash assistance yet, because a number for it is missing in Axiom's rules. The State can run its income test only once the whole family is registered to the case. Until then the rules don't find it eligible."
      );
      expect(outputOf(usual, "az_tanf_prospectively_eligible")?.failed_because?.map(({ name }) => name)).toEqual(["ca_needy_family_test_conducted"]);
    }
  });

  it("Arizona: names no figure for such a family when one of the two numbers is stated, because the other figure has an amount then", async () => {
    const figures = ["az_tanf_payment_standard", "ca_needy_family_income_limit"];
    for (const [stated, given, open] of [[{ [BASE_YEAR]: 100_000 }, figures[0], figures[1]], [{ [CURRENT]: 25_000 }, figures[1], figures[0]]] as Array<[Facts, string, string]>) {
      const result = await compute(AZ, { ...PARENT, [REGISTERED]: false, ...stated }, ...figures);
      expect(outputOf(result, given)?.value, given).toBeGreaterThan(0);
      expect([outputOf(result, open)?.value, result.not_calculated!.outputs], open).toEqual([null, [open]]);
      const said = result.applied.disclosures.filter((text) => text.startsWith("Axiom can't calculate"));
      expect(said, open).toHaveLength(1);
      expect(said[0], open).not.toMatch(/payment standard|income limit|poverty level/);
    }
  });

  it("Arizona: otherwise no \"not eligible\", whatever is stated of the family, and the number that is missing by its name", async () => {
    // The State doesn't run the test that asks for the registration for kinship foster care and some Tribal cases.
    // The first of them can be stated in one input or in two.
    const exempt = [
      { ...PARENT, kinship_foster_care_child_only_case: true }, { ...PARENT, tribal_tanf_budgetary_unit_for_which_ca_needy_family_test_is_not_conducted: true },
      { kinship_foster_care_case: true, adult_caretaker_is_nonparent_caretaker_relative_applying_for_child_only: true },
    ].map((facts) => ({ ...facts, [REGISTERED]: false }));
    for (const facts of [{}, ...exempt, { ...PARENT, kinship_foster_care_child_only_case: true }, { ...PARENT, gross_countable_income: 3_595 }]) {
      for (const output of ["az_tanf_prospectively_eligible", "az_tanf_eligible_no_pay"]) {
        const looked = await look(AZ, output, facts);
        expect([looked.value, looked.not_calculated?.missing_inputs], output).toEqual([null, [BASE_YEAR, CURRENT]]);
        expect(reason(looked)[0]).toContain("The payment standard is a share of the 1992 poverty level. The income limit is a share of the current poverty level, and Axiom's rules don't have these numbers.");
      }
    }
    const limit = await look(AZ, "ca_needy_family_income_limit", { ...PARENT, [BASE_YEAR]: 10_000 });
    expect([limit.value, limit.not_calculated?.missing_inputs]).toEqual([null, [CURRENT]]);
    expect(reason(limit)[0]).not.toContain("1992");
  });

  it("Connecticut: its payment standard is missing too, but only for a family in subsidized housing", async () => {
    const housing = "ct_tfa_subsidized_housing_attributed_income";
    const poverty = { federal_poverty_level: 2_000 };
    const looked = await look(CT, housing, { ...HOUSED, ...poverty });
    expect([looked.value, looked.not_calculated?.missing_inputs]).toEqual([null, ["payment_standard_for_family"]]);
    const OWN = "In subsidized housing, 8 percent of the payment standard counts as income. That calculation needs a figure of its own, and Axiom's rules don't have that number.";
    expect(reason(looked)[0]).toContain(OWN);
    // The family's payment standard stands on the same card.
    const result = await compute(CT, { ...HOUSED, ...poverty }, "ct_tfa_payment_standard", housing);
    expect(["ct_tfa", housing].map((name) => outputOf(result, name)?.value)).toEqual([null, null]);
    expect(outputOf(result, "ct_tfa_payment_standard")?.value).toBeGreaterThan(0);
    expect(reason(result)[0]).toContain(OWN);
    expect((await look(CT, housing)).value).toBe(0);
    expect((await look(CT, housing, { ...HOUSED, payment_standard_for_family: 1_000 })).value).toBe(80);
    expect(outputOf(await compute(CT, { ...HOUSED, ...poverty, payment_standard_for_family: 803 }), "ct_tfa")?.value).toBeGreaterThan(0);
  });

  it("Delaware: keeps the $0 of a household that says it has no child and nobody pregnant, but not the grant before that test", async () => {
    const facts = { assistance_unit_member_count: 3, household_has_minor_or_pregnant_member: false };
    const adults = await compute(DE, facts, "de_tanf_monthly_benefit");
    expect([outputOf(adults, "de_tanf_annual_benefit")?.value, outputOf(adults, "de_tanf_monthly_benefit")?.value]).toEqual([0, 0]);
    expect(adults).not.toHaveProperty("not_calculated");
    expect(reason(adults)).toEqual([]);
    expect((await look(DE, "de_tanf_annual_benefit", facts)).value).toBe(0);
    // Beside the grant, the sentence is about the grant alone.
    for (const result of [await compute(DE, facts, "de_tanf", "de_tanf_monthly_benefit"), await look(DE, "de_tanf", facts)]) {
      expect(result.not_calculated!.outputs).toEqual(["de_tanf"]);
      expect(result.not_calculated!.hint).not.toContain("State's office");
      expect(result.applied.disclosures.filter((text) => text.startsWith("Axiom can't calculate"))).toEqual([
        "Axiom can't calculate Delaware's grant before the test for a child or a pregnant member yet, because a number for it is missing in Axiom's rules. Without a child or a pregnant member the benefit is $0 all the same.",
      ]);
    }
  });

  it("Connecticut: a withheld verdict lists no requirement, and a number of 0 isn't called missing", async () => {
    const facts = { family_assets: 1_700, ...EARNS_500 };
    const looked = await look(CT, "ct_tfa_eligible", facts);
    expect(looked.value).toBeNull();
    for (const field of ["requires", "requires_any", "requires_partial"]) expect(looked, field).not.toHaveProperty(field);
    for (const value of [0, -10]) {
      expect((await compute(CT, { ...facts, federal_poverty_level: value })).not_calculated!.hint).toContain("No amount above 0 was given for federal_poverty_level.");
    }
  });

  it("calculates once the number is stated, and only with an amount above 0", async () => {
    for (const [program, facts, amount] of [
      [AZ, { ...PARENT, [BASE_YEAR]: 10_000, [CURRENT]: 25_000 }, "az_tanf"], [CT, { ...EARNS_500, federal_poverty_level: 2_000 }, "ct_tfa"],
      [DE, { assistance_unit_member_count: 3, household_has_minor_or_pregnant_member: true, applicable_tanf_standard_of_need: 1_500 }, "de_tanf_annual_benefit"],
    ] as const) {
      const result = await compute(program, facts);
      expect(result, program).not.toHaveProperty("not_calculated");
      expect(outputOf(result, amount)?.value, program).toBeGreaterThan(0);
    }
    expect(outputOf(await compute(CT, { ...EARNS_500, federal_poverty_level: "2000" }), "ct_tfa")?.value).toBeGreaterThan(0);
    for (const value of [true, false, 0, -5, ""]) expect(outputOf(await compute(CT, { ...EARNS_500, federal_poverty_level: value }), "ct_tfa")?.value, String(value)).toBeNull();
  });

  it("Delaware: says that the payment standard is an old one wherever it stands, and only there", async () => {
    const OLD = /^\$338 is Delaware's payment standard through September 2026\./;
    const three = { assistance_unit_member_count: 3 };
    const old = (result: Result) => result.applied.disclosures.filter((text) => /payment standard through September/.test(text));
    for (const result of [await look(DE, "de_tanf_payment_standard", three), await compute(DE, three, "de_tanf_payment_standard")]) {
      expect(old(result)).toHaveLength(1);
      expect(old(result)[0]).toMatch(OLD);
    }
    for (const result of [await look(DE, "one_third_disregard_rate"), await compute(DE, { ...three, household_has_minor_or_pregnant_member: false }), await look(CT, "ct_tfa_payment_standard")]) {
      expect(old(result)).toEqual([]);
    }
  });

  it("reports a mistake in the call, and gives other programs' results, as before", async () => {
    expect(await compute(CT, { family_asets: 100 })).toHaveProperty("suggestions");
    const tanf = await compute("us-ut-tanf", { household_size: 3 });
    expect(tanf).not.toHaveProperty("not_calculated");
  });
});

describe.skipIf(!hasEngine)("cash assistance whose calculation leaves out a figure of the State, on the compiled rules", () => {
  // Indiana's tables start in March 2026.
  const period = "2026-12";
  const compute = async (program: string, facts: Facts) => (await run("compute", { program, facts, period })).result;
  const look = async (program: string, output: string, facts: Facts) => (await run("lookup_value", { program, output, facts, period })).result;
  const OFFICE = " can say whether a family qualifies and for how much.";
  const TEST = {
    ca: "Axiom's income test for new applicants leaves out the State's maximum aid payment. ",
    onAid: "Axiom's income test for families already on aid leaves out the State's reporting threshold. ",
    indiana: "Axiom's income test for Indiana leaves out the State's limit. ",
  };
  const CALIFORNIA = "Axiom can't calculate cash assistance in California yet. The calculation leaves out the cost-of-living adjustments to the payment. ";
  const INDIANA = "Axiom can't calculate cash assistance in Indiana yet. Its payment table in Axiom's rules leaves out most family sizes. ";
  const ALASKA = "Axiom can't calculate cash assistance in Alaska for a family with income yet. Axiom's rules don't have the deductions from wages, so the amount could come out too low. ";
  const GEORGIA = "Axiom can't calculate cash assistance in Georgia for a family with income yet. The calculation leaves out the deduction for earnings, so the amount could come out too low. ";
  const UTAH = "Axiom's income test for Utah leaves out the State's limit, so it can't say yet whether a family with income passes. ";
  // A mother with two children, all of them on aid.
  const ca = { eligible_needy_person_count_in_same_home: 3, eligible_needy_person_count_in_family: 3 };
  const fl = { filing_unit_size: 3 };
  const ga = { assistance_unit_member_count: 3, household_has_minor_or_pregnant_member: true };
  const ak = { assistance_unit_size: 3, resources_within_limits_under_7_aac_45_280: true };
  const applicants = { assistance_group_is_tanf_or_refugee_cash_assistance_applicant: true };
  const ut = {
    household_size: 3, qualifying_minor_dependent_child_count: 2, application_completion_requirement_met: true,
    household_satisfies_other_fep_and_r986_100_eligibility_requirements: true, school_age_minor_children_attend_school_or_are_exempt: true,
  };

  it.each<[string, string, Facts, Record<string, unknown>, string]>([
    ["California", "us-ca-tanf", ca, { calworks_monthly_aid_payment: 663, calworks_applicant_income_eligible: "not_holds", calworks_recipient_income_eligible: "holds" }, `${CALIFORNIA}${TEST.ca}${TEST.onAid}The county's CalWORKs office`],
    ["Florida", "us-fl-tca", fl, { fl_tca: 0, fl_tca_eligible: "holds", fl_tca_net_income_eligible: "holds", fl_tca_gross_income_eligible: "holds" },
      "Axiom can't calculate cash assistance in Florida yet. The payment depends on what the family pays for housing, and the calculation leaves that out. Axiom's gross income test for Florida leaves out the State's limit. The State's cash assistance office"],
    ["Utah", "us-ut-tanf", { ...ut, household_gross_countable_income: 400 }, { ut_fep_gross_income_eligible: "not_holds", ut_fep_eligible: "not_holds", ut_fep_work_expense_allowance: 0 }, `${UTAH}The State's cash assistance office`],
    ["Georgia", "us-ga-tanf", { ...ga, assistance_unit_included_income: 400 }, { ga_tanf_annual_benefit: 288 }, `${GEORGIA}The State's cash assistance office`],
    ["Alaska", "us-ak-tanf", { ...ak, total_gross_monthly_income: 1_500, total_nonexempt_gross_monthly_income: 1_500 }, { ak_atap: 279, ak_atap_eligible: "holds" }, `${ALASKA}The State's cash assistance office`],
    ["Indiana", "us-in-tanf", { assistance_group_size: 3, gross_income: 0, ...applicants }, { in_tanf_ongoing_monthly_benefit: 248, in_tanf_new_application_monthly_benefit: 248, in_tanf_gross_income_eligible: "holds" }, `${INDIANA}${TEST.indiana}The State's cash assistance office`],
  ])("%s: gives a mother with two children no value where the calculation goes wrong, and everything else as calculated", async (_state, slug, facts, wrong, why) => {
    const live = await calculate({ program: getProgram(slug)!, period, facts });
    expect(values(live.outputs)).toMatchObject(wrong);
    const result = await compute(slug, facts);
    expect(values(result.outputs!)).toEqual({ ...values(live.outputs), ...Object.fromEntries(Object.keys(wrong).map((name) => [name, null])) });
    expect(new Set(result.not_calculated!.outputs)).toEqual(new Set(Object.keys(wrong)));
    expect(result.applied.disclosures.filter((text) => text.startsWith("Axiom"))).toEqual([why + OFFICE]);
    expect(result.applied.notes.join("\n")).not.toMatch(/\$0/);
    expect(result.not_calculated!.hint).not.toContain("No amount above 0");
    for (const name of Object.keys(wrong)) expect((await look(slug, name, facts)).value, name).toBeNull();
  }, 60_000);

  it.each<[string, string, Facts, Record<string, unknown>]>([
    ["California, by the maximum aid that was stated", "us-ca-tanf", { ...ca, maximum_aid_payment_under_section_11450: 1_175, reasonably_anticipated_income: 1_500, family_income: 1_500 }, { calworks_applicant_income_eligible: "not_holds" }],
    ["Florida, over the asset limit", "us-fl-tca", { ...fl, tca_sfu_total_countable_assets_excluding_tca_deemed_individual_assets: 5_000 }, { fl_tca_resources_eligible: "not_holds" }],
    ["Florida, with the State's figures", "us-fl-tca", { ...fl, applicable_budget_standard: 303, appropriate_eligibility_standard: 4_109 }, { fl_tca: 303, fl_tca_eligible: "holds", fl_tca_gross_income_eligible: "holds" }],
    ["Utah, without income", "us-ut-tanf", ut, { ut_fep_payment_standard_amount: 662, ut_fep_gross_income_eligible: "holds", ut_fep_eligible: "holds" }],
    ["Georgia, without income", "us-ga-tanf", ga, { ga_tanf_annual_benefit: 3_360 }],
    ["Georgia, with the deduction", "us-ga-tanf", { ...ga, assistance_unit_included_income: 400, allowable_earned_income_deductions: 250 }, { ga_tanf_annual_benefit: 3_288 }],
    ["Alaska, without income", "us-ak-tanf", ak, { ak_atap_maximum_payment: 923, ak_atap: 924, ak_atap_eligible: "holds" }],
    ["Indiana, six people", "us-in-tanf", { assistance_group_size: 6, participating_members: 6 }, { in_tanf_ongoing_monthly_benefit: 825, in_tanf_new_application_monthly_benefit: 825 }],
    ["Indiana, three children with a relative", "us-in-tanf", { assistance_group_size: 3, participating_members: 3, assistance_group_has_recipient_parent_children_only: true }, { in_tanf_ongoing_monthly_benefit: 513 }],
  ])("%s: keeps what holds", async (_case, slug, facts, holds) => {
    const result = await compute(slug, facts);
    expect(values(result.outputs!)).toMatchObject(holds);
    expect(result.not_calculated?.outputs ?? []).not.toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^(${Object.keys(holds).join("|")})$`))]));
    const live = await calculate({ program: getProgram(slug)!, period, facts });
    for (const name of Object.keys(holds)) expect(outputOf(result, name), name).toEqual(live.outputs.find((o) => o.name === name));
  }, 60_000);

  it("counts every way in which income is stated, and no fact that says there is none", async () => {
    for (const [slug, facts, output, ways] of [
      ["us-ga-tanf", ga, "ga_tanf_annual_benefit", [
        { assistance_unit_included_income: "400" }, { income_deemed_from_non_assistance_unit_members: 400 }, { assistance_unit_has_employed_individual: true },
        { individual_is_employed: true }, { earned_income_from_primary_job: 400 }, { earned_income_from_additional_jobs: 400 },
      ]],
      ["us-ak-tanf", ak, "ak_atap", [{ total_gross_monthly_income: 400 }, { total_nonexempt_gross_monthly_income: 400 }]],
      ["us-ut-tanf", ut, "ut_fep_eligible", [{ household_gross_countable_income: 400 }]],
      ["us-in-tanf", { assistance_group_size: 6, participating_members: 6 }, "in_tanf_ongoing_monthly_benefit", [{ gross_income: 400 }, { non_exempt_gross_earned_income: 400 }]],
    ] as Array<[string, Facts, string, Facts[]]>) {
      for (const way of ways) {
        expect((await look(slug, output, { ...facts, ...way })).value, JSON.stringify(way)).toBeNull();
        const none = Object.fromEntries(Object.entries(way).map(([name, value]) => [name, value === true ? false : 0]));
        expect((await look(slug, output, { ...facts, ...none })).value, JSON.stringify(none)).not.toBeNull();
      }
    }
  }, 60_000);

  it("Indiana: gives the reason for a size that its table lacks, where the engine stops", async () => {
    for (const size of [2, 3, 5, 7]) {
      const facts = { assistance_group_size: size, participating_members: size };
      await expect(calculate({ program: getProgram("us-in-tanf")!, period, facts }), String(size)).rejects.toThrow("has no value for key");
      const result = await compute("us-in-tanf", facts);
      expect(result, String(size)).not.toHaveProperty("error");
      expect(result.outputs!.map((o) => o.value), String(size)).toEqual([null, null, null]);
      expect(result.applied.disclosures).toContain(`${INDIANA}${TEST.indiana}The State's cash assistance office${OFFICE}`);
    }
  }, 60_000);

  it("California: the State's own tables stay to be looked up", async () => {
    for (const [region, amount] of [[1, 1_175], [2, 1_115]]) {
      const looked = await look("us-ca-tanf", `calworks_region_${region}_maximum_aid_payment`, { persons_on_aid: 3 });
      expect([looked.value, looked.not_calculated]).toEqual([amount, undefined]);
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
    return { ...result, taken_as_given: { result: `$${amount}`, facts: takenAsGiven(options) } };
  }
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
    taken_as_given: { ...result.taken_as_given, result: "The first month" },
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
    for (const more of [...[false, true, "", " ", -5].map((share): Facts => ({ [SHARE]: share })), ...(slug === "us-ca-snap" ? UNREAD : [])]) {
      expect(outputOf(await snap(slug, { ...facts, ...more }), "snap_benefit")?.value, JSON.stringify(more)).toBeNull();
    }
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

  it.each(STATES)("%s: keeps the right $0 of a full month, with the first month unstated or answered no", async (slug) => {
    // An older household with too much income for an amount. New York calls it eligible, California denies it.
    const facts = { ...answers(slug).facts, household_size: 3, snap_member_is_elderly_or_disabled: true, snap_total_monthly_unearned_income: 2_900 };
    for (const month of [facts, { ...facts, household_initial_month: false }] as Facts[]) {
      const live = await before(slug, month);
      expect(values(live.outputs)).toEqual({ snap_eligible: slug === "us-ny-snap" ? "holds" : "not_holds", snap_benefit: 0 });
      const result = await snap(slug, month);
      expect(result).toEqual(live);
      expect(result.taken_as_given).toMatchObject({ result: "$0" });
      expect(result.applied.disclosures).not.toContain(REASON);
      const looked = await look(slug, "snap_benefit", month);
      expect([looked.value, looked.not_calculated, looked.taken_as_given]).toEqual([0, undefined, expect.objectContaining({ result: "$0" })]);
    }
  }, 60_000);

  it("California: still warns that an input on the first month reaches no result, whatever is asked for", async () => {
    const slug = "us-ca-snap";
    for (const unread of UNREAD) {
      const facts = { ...answers(slug).facts, ...FLAG, ...unread };
      for (const result of [await snap(slug, facts), await look(slug, "snap_benefit", facts), await look(slug, "snap_maximum_allotment", facts)]) {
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

  it("changes nothing in Colorado", async () => {
    const slug = "us-co-snap";
    for (const [day, income] of [["2026-01-16", 0], ["2026-01-01", 1_139], ["2025-12-16", 0]] as const) {
      const facts = { ...answers(slug).facts, initial_application_month: true, application_date: day, other_gain_or_benefit_payments: income };
      expect(await snap(slug, facts, undefined, ["snap_allotment"]), day).toEqual(await before(slug, facts, undefined, ["snap_allotment"]));
    }
  });
});
