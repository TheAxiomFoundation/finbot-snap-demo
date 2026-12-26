/** The stopped results on the real engine: the gaps are still in the pinned
 *  release, for each program where a few facts show it, and nothing but the
 *  stopped results is missing. When a release fills one, the test with the
 *  program's name fails; delete its entry in stopped-results.ts then. */
import { describe, expect, it } from "vitest";

import { engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { computeProgram, type Facts } from "./request-builder";
import { partialStops } from "./stopped-results";
import { tools } from "./tools";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const period = "2026-01";
const unfiltered = async (slug: string, facts: Facts = {}, at = period) =>
  Object.fromEntries((await computeProgram({ program: getProgram(slug)!, period: at, facts })).outputs.map((o) => [o.name, o.value]));
const given = async (program: string, facts: Facts = {}, at = period) =>
  (await tools.compute.execute!({ program, period: at, facts }, { toolCallId: "t", messages: [] })) as Record<string, any>;
const values = (result: Record<string, any>) => Object.fromEntries(result.outputs.map((o: { name: string; value: unknown }) => [o.name, o.value]));

describe.skipIf(!hasEngine)("the gaps in the pinned release", () => {
  it.each<[string, Facts, Record<string, unknown>]>([
    ["us-fl-tca", { filing_unit_size: 3 }, { fl_tca: 0 }],
    ["us-az-tanf", {}, { az_tanf_payment_standard: 0, az_tanf_prospectively_eligible: "not_holds", az_tanf: 0 }],
    ["us-ct-tanf", {}, { ct_tfa_payment_standard: 0, ct_tfa: 0 }],
    ["us-de-tanf", { household_has_minor_or_pregnant_member: true, assistance_unit_member_count: 3 }, { de_tanf_annual_benefit: 0 }],
    ["us-ca-tanf", { eligible_needy_person_count_in_family: 3, eligible_needy_person_count_in_same_home: 3 }, { calworks_monthly_aid_payment: 663, calworks_applicant_income_eligible: "not_holds" }],
    ["us-ut-tanf", { household_size: 3, household_gross_countable_income: 100 }, { ut_fep_gross_income_eligible: "not_holds" }],
    ["us-tx-tanf", { tanf_case_is_caretaker_without_second_parent: true, tanf_family_size: 3 }, { tx_tanf: 0 }],
    // Two amounts for one family: the State's own table says $923.
    ["us-ak-tanf", { assistance_unit_size: 3 }, { ak_atap_eligible: "not_holds", ak_atap_resources_eligible: "holds", ak_atap: 924, ak_atap_maximum_payment: 923 }],
    // $309 for the rent: Albany's limit for three, wherever the family lives.
    ["us-ny-tanf", { family_size: 3, number_of_persons_in_household: 3, household_has_verified_rental_obligation: true, monthly_rent_amount_actually_paid: 1000 }, { ny_tanf: 698 }],
  ])("%s", async (slug, facts, wrong) => {
    expect(await unfiltered(slug, facts)).toMatchObject(wrong);
  });

  it("us-fiit: the final tax is $0 beside a regular tax", async () => {
    expect(await unfiltered("us-fiit", { filing_status: 1, taxable_income: 95000 }, "2026")).toMatchObject({
      regular_tax_before_credits: 10904, income_tax_before_credits: 0, income_tax_before_refundable_credits: 0,
    });
  });
});

describe.skipIf(!hasEngine)("what the tools give", () => {
  it("every other result with its own value", async () => {
    const cases: Array<[string, Facts, string?]> = [
      ["us-fiit", { filing_status: 1, taxable_income: 95000 }, "2026"],
      ["us-fiit", { filing_status: 1, taxable_income: 95000, prior_deficiency_denial_without_required_eligibility_information: true }, "2026"],
      ["us-ut-tanf", { household_size: 3 }],
      ["us-tx-tanf", { tanf_case_is_caretaker_without_second_parent: true, tanf_family_size: 3 }],
      ["us-tx-tanf", { tanf_case_is_caretaker_without_second_parent: true, tanf_family_size: 3, household_adjusted_gross_income: 200 }],
      ["us-ak-tanf", { assistance_unit_size: 3 }],
      ["us-ak-tanf", { assistance_unit_size: 3, total_gross_monthly_income: 800, total_nonexempt_gross_monthly_income: 800 }],
    ];
    for (const [slug, facts, at] of cases) {
      const all = await unfiltered(slug, facts, at);
      const result = await given(slug, facts, at);
      const left = values(result);
      const label = `${slug} ${JSON.stringify(facts)}`;
      const gone = Object.keys(all).filter((name) => !(name in left));
      expect(left, label).toEqual(Object.fromEntries(Object.entries(all).filter(([name]) => !gone.includes(name))));
      const named = (result.not_calculated ?? []).flatMap((entry: { outputs: string[] }) => entry.outputs);
      expect(gone.sort(), label).toEqual(named.sort());
      for (const name of gone) expect(JSON.stringify({ ...result, not_calculated: [] }), `${label}: ${name}`).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
  }, 120_000);

  it("Texas's amount without income, and a question where nobody said who takes care of the children", async () => {
    const texas = { tanf_family_size: 3 };
    expect(values(await given("us-tx-tanf", { ...texas, tanf_case_is_caretaker_without_second_parent: true }))).toMatchObject({ tanf_first_month_grant_amount: 382 });
    expect(await given("us-tx-tanf", texas)).toMatchObject({ kind: "family_facts_missing" });
  }, 60_000);

  it("Georgia's amount without income, and none with it", async () => {
    const family = { household_has_minor_or_pregnant_member: true, determination_is_at_application: true, assistance_unit_member_count: 3 };
    expect(values(await given("us-ga-tanf", family))).toEqual({ ga_tanf_annual_benefit: 3360 });
    expect(await given("us-ga-tanf", { assistance_unit_member_count: 3 })).toMatchObject({ kind: "family_facts_missing" });
    const [georgia] = partialStops("us-ga-tanf");
    expect(await given("us-ga-tanf", { ...family, assistance_unit_included_income: 300 })).toMatchObject({ kind: "result_stopped", error: georgia.sentence });
    expect(values(await given("us-ga-tanf", { ...family, assistance_unit_included_income: 300, allowable_earned_income_deductions: 250 }))).toHaveProperty("ga_tanf_annual_benefit");
  }, 60_000);
});
