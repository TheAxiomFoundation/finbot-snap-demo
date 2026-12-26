/** The stopped results on the real engine: the gaps are still in the pinned
 *  release, for each program where a few facts show it, and nothing but the
 *  stopped results is missing. When a release fills one, the test with the
 *  program's name fails. Take that gap out of the entry in stopped-results.ts
 *  then, and the entry with the last one. */
import { describe, expect, it } from "vitest";

import { engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { computeProgram, type Facts } from "./request-builder";
import { FAMILIES, partialStops } from "./stopped-results";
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
const looked = async (program: string, output: string, facts: Facts = {}, at = period) =>
  (await tools.lookup_value.execute!({ program, output, period: at, facts }, { toolCallId: "t", messages: [] })) as Record<string, any>;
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

  it("us-in-tanf: a parent with children gets no amount for two to five people", async () => {
    // Its table of poverty levels starts in March 2026.
    const amounts = (participating_members: number) => unfiltered("us-in-tanf", { participating_members }, "2026-06");
    for (const [size, amount] of [[1, 248], [6, 825]]) expect(await amounts(size)).toMatchObject({ in_tanf_new_application_monthly_benefit: amount });
    for (const size of [2, 3, 4, 5]) {
      await expect(amounts(size), `${size}`).rejects.toThrow(/recipient_parent_or_caretaker_ag_table` has no value for key/);
    }
  }, 60_000);

  it("us-co-snap: the published amount for a first month is the full month's", async () => {
    const alone = { household_size: 1, initial_application_month: true, application_date: "2026-01-16" };
    const { outputs } = await computeProgram({
      program: getProgram("us-co-snap")!, period, facts: alone, extraOutputs: ["snap_monthly_allotment", "snap_allotment"],
    });
    const value = Object.fromEntries(outputs.map((o) => [o.name, o.value]));
    // The rules' own step isn't right here either: from the 16th on, 16 of 31
    // days make $153. The app ends a month on the next one's first day, and
    // the rule adds a day to that: 17 of 32.
    expect(value).toMatchObject({ snap_benefit: 298, snap_monthly_allotment: 298, snap_allotment: 158 });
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
    // Two parents whose family size is left open: two people are assumed.
    expect(values(await given("us-tx-tanf", { tanf_case_is_caretaker_with_second_parent: true }))).toMatchObject({ tanf_first_month_grant_amount: 253 });
    for (const facts of [texas, { ...texas, household_adjusted_gross_income: 200 }]) {
      expect(await given("us-tx-tanf", facts)).toMatchObject({ kind: "family_facts_missing" });
      expect(await looked("us-tx-tanf", "tx_tanf_payment_standard", facts)).toMatchObject({ kind: "family_facts_missing" });
    }
  }, 60_000);

  it("$0 for an adult without children, with who the program is for", async () => {
    for (const { program, facts, none } of FAMILIES) {
      const no = Object.fromEntries(facts.map((fact) => [fact, false]));
      const result = await given(program, no);
      expect(new Set(Object.values(values(result))), program).toEqual(new Set([0]));
      expect(result.not_calculated.map((entry: { reason: string }) => entry.reason), program).toEqual([none]);
    }
    expect(await looked("us-tx-tanf", "tx_tanf_payment_standard", { tanf_case_is_non_caretaker: false })).toMatchObject({ error: FAMILIES[1].question });
  }, 60_000);

  it("Alabama's amount with a child, and a question where nobody said whether there is one", async () => {
    const family = { assistance_unit_size: 3 };
    expect(values(await given("us-al-tanf", { ...family, household_has_minor_or_pregnant_member: true }))).toEqual({ al_tanf_annual_benefit: 4128 });
    expect(await given("us-al-tanf", family)).toMatchObject({ kind: "family_facts_missing" });
    expect(await looked("us-al-tanf", "al_tanf_monthly_benefit", family)).toMatchObject({ kind: "family_facts_missing" });
  }, 60_000);

  it("Colorado's SNAP for a full month, and none for the first", async () => {
    const alone = { household_size: 1 };
    expect(values(await given("us-co-snap", alone))).toEqual({ snap_eligible: "holds", snap_benefit: 298 });
    const months: Facts[] = [{ initial_application_month: true }, { application_date: "2026-01-16" }];
    for (const month of months) {
      const first = await given("us-co-snap", { ...alone, ...month });
      expect(values(first)).toEqual({ snap_eligible: "holds" });
      expect(first.not_calculated).toEqual([{ outputs: ["snap_benefit"], reason: partialStops("us-co-snap")[0].sentence }]);
      for (const output of ["snap_allotment", "snap_days_in_application_month", "snap_initial_month_proration_days", "snap_initial_month_proration_factor"]) {
        expect(await looked("us-co-snap", output, { ...alone, ...month }), output).toMatchObject({ kind: "result_stopped" });
      }
    }
  }, 60_000);

  it("Georgia's amount without income, and none with it", async () => {
    const family = { household_has_minor_or_pregnant_member: true, determination_is_at_application: true, assistance_unit_member_count: 3 };
    expect(values(await given("us-ga-tanf", family))).toEqual({ ga_tanf_annual_benefit: 3360 });
    expect(await given("us-ga-tanf", { assistance_unit_member_count: 3 })).toMatchObject({ kind: "family_facts_missing" });
    const [georgia] = partialStops("us-ga-tanf");
    expect(await given("us-ga-tanf", { ...family, assistance_unit_included_income: 300 })).toMatchObject({ kind: "result_stopped", error: georgia.sentence });
    // $74 a month went out as the amount "without income".
    expect(await given("us-ga-tanf", { ...family, assistance_unit_included_income: 600, allowable_earned_income_deductions: 250 })).toMatchObject({ kind: "result_stopped", error: georgia.sentence });
  }, 60_000);
});
