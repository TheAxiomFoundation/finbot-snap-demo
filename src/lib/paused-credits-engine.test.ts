/** The limits in the app's words on the two paused credits, on the real engine:
 *  the rules use the same numbers for the visitors' cases. */
import { describe, expect, it } from "vitest";

import { engineAvailable, numericOutput, output } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { computeProgram, type Facts, type MemberSpec } from "./request-builder";
import { tools } from "./tools";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const program = getProgram("us-fiit")!;
const { tax_numbers: limits } = getCatalog();
const run = (name: string, facts: Facts, members: MemberSpec[] = []) =>
  computeProgram({ program, period: "2026", facts, ...(members.length > 0 && { members }), outputsOverride: [name] });

const filer: MemberSpec = { facts: { is_taxpayer: true, age: 40, individual_age_at_close_of_calendar_year: 40 } };
const child: MemberSpec = {
  facts: {
    age: 10,
    individual_age_at_close_of_calendar_year: 10,
    individual_is_child_of_taxpayer_or_descendant_of_such_child: true,
    individual_is_younger_than_taxpayer: true,
    individual_principal_place_of_abode_with_taxpayer_fraction: 1,
    qualifying_child_principal_place_of_abode_is_in_united_states: true,
    qualifying_child_ssn_included_on_return: true,
    qualifying_child_ssn_is_valid_for_subsection_h: true,
    ctc_child_satisfies_subsection_c: true,
    ctc_child_satisfies_dependency_rules: true,
    ctc_child_deduction_allowed: true,
  },
};
const children = (count: number) => Array.from({ length: count }, () => child);

describe.skipIf(!hasEngine)("the limits of the paused credits", () => {
  it("the most by children, and the income where the earned income credit begins to shrink", async () => {
    for (const count of [0, 1, 2, 3]) {
      const members = [filer, ...children(count)];
      expect(numericOutput(await run("eitc_maximum", { filing_status: 3 }, members), "eitc_maximum"), `${count}`).toBe(limits.eitc_maximum_credit_amounts.values[count]);
      for (const [status, name] of [[3, "eitc_threshold_phaseout_amounts_other"], [1, "eitc_threshold_phaseout_amounts_joint"]] as const) {
        const start = await run("eitc_phase_out_start", { filing_status: status }, members);
        expect(numericOutput(start, "eitc_phase_out_start"), `${name}, ${count}`).toBe(limits[name].values[count]);
      }
    }
  }, 60_000);

  it("the investment limit, and the ages without children", async () => {
    const [most] = limits.eitc_maximum_investment_income.values;
    const invested = async (amount: number) =>
      output(await run("eitc_investment_income_eligible", { eitc_relevant_investment_income: amount }), "eitc_investment_income_eligible");
    expect([await invested(most), await invested(most + 1)]).toEqual(["holds", "not_holds"]);
    const [from] = limits.eitc_childless_minimum_age.values;
    const [until] = limits.eitc_childless_age_ceiling_exclusive.values;
    const aged = async (age: number) => output(await run("eitc_childless_age_eligible", {}, [{ facts: { age } }]), "eitc_childless_age_eligible");
    expect([await aged(from - 1), await aged(from), await aged(until - 1), await aged(until)]).toEqual(["not_holds", "holds", "holds", "not_holds"]);
  }, 60_000);

  it("the child tax credit for a child and another dependent, and the income where both begin to shrink", async () => {
    const parents = { taxpayer_or_spouse_ssn_included_on_return: true, taxpayer_or_spouse_ssn_is_valid_for_subsection_h: true };
    const most = async (facts: Facts) => numericOutput(await run("ctc_maximum_before_phaseout", { filing_status: 1, ...facts }, [filer, child]), "ctc_maximum_before_phaseout");
    expect(await most(parents)).toBe(limits.ctc_child_maximum_amount.values[0]);
    // Without the parents' numbers the child counts as another dependent.
    expect(await most({})).toBe(limits.ctc_other_dependent_amount_under_subsection_h.values[0]);
    const from = async (filing_status: number) => numericOutput(await run("ctc_phaseout_threshold", { filing_status }), "ctc_phaseout_threshold");
    expect(await from(1)).toBe(limits.ctc_joint_phase_out_threshold_under_subsection_h.values[0]);
    expect(await from(0)).toBe(limits.ctc_other_phase_out_threshold_under_subsection_h.values[0]);
  }, 60_000);

  it("the tax starter's answer is $5,752, and the credits' results aren't in it", async () => {
    const result = await tools.compute.execute!(
      { program: "us-fiit", period: "2026", facts: { filing_status: 0, taxable_income: 50000 } }, { toolCallId: "t", messages: [] }
    ) as { outputs: Array<{ name: string; value: unknown }> };
    expect(result.outputs.map(({ name, value }) => [name, value])).toEqual([["regular_tax_before_credits", 5752]]);
  }, 60_000);
});
