/** Cash assistance whose standard needs a number the release doesn't have:
 *  no $0 for it, and everything else as before. The mixed questions are tested
 *  through the chat's own route (paused-answer.test.ts). */
import { describe, expect, it } from "vitest";

import { engineAvailable } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { MISSING_NUMBER, missingNumber } from "./missing-number";
import { computeProgram, type Facts } from "./request-builder";
import { tools } from "./tools";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
type Result = Record<string, unknown> & { outputs?: Array<{ name: string; value: unknown }>; applied: { disclosures: string[] } };
const run = async (name: "compute" | "lookup_value", args: object) => {
  const { _ms, ...result } = await (tools[name].execute as unknown as (args: object, options: object) => Promise<Result>)(args, { toolCallId: "t", messages: [] });
  expect(typeof _ms).toBe("number");
  return result as Result;
};
const valueOf = (result: Result, name: string) => result.outputs?.find((o) => o.name === name)?.value;

const AZ_PARENT = {
  all_members_of_caretaker_relative_family_registered_to_case: true,
  caretaker_relative_is_parent_or_nonparent_caretaker_relative_applying_for_self_and_child: true,
};
/** A family for each State, the outputs that hang on the number for it, and
 *  the number. */
const STATES: Record<string, { family: Facts; amount: string; hanging: string[]; number: Facts }> = {
  "us-az-tanf": {
    family: AZ_PARENT, amount: "az_tanf",
    hanging: [
      "ca_annual_payment_standard", "ca_needy_family_income_limit", "ca_payment_standard_net_unrounded_payment", "ca_payment_standard_test_met",
      "ca_prospective_eligibility_requirements_met", "ca_payment_under_minimum_issuance_amount",
      "az_tanf_payment_standard", "az_tanf_prospectively_eligible", "az_tanf_payable", "az_tanf_monthly_unrounded_payment", "az_tanf",
    ],
    number: { federal_poverty_level_for_payment_standard_base_year: 10_000, current_federal_poverty_level_for_caretaker_relative_family_size: 25_000 },
  },
  "us-ct-tanf": {
    family: { total_gross_earnings: 500, ct_tfa_countable_income_at_application: 500 }, amount: "ct_tfa",
    hanging: [
      "temporary_family_assistance_standard_of_need", "temporary_family_assistance_payment_standard", "gross_earnings_eligibility", "benefit_after_high_earnings_reduction",
      "ct_tfa_need_standard", "ct_tfa_payment_standard", "ct_tfa_payment_standard_after_housing_attribution", "ct_tfa_income_eligible",
      "monthly_award_before_high_earnings_reduction", "ct_tfa_eligible", "ct_tfa",
    ],
    number: { federal_poverty_level: 2_000 },
  },
  "us-de-tanf": {
    family: { assistance_unit_member_count: 3, household_has_minor_or_pregnant_member: true }, amount: "de_tanf_annual_benefit",
    hanging: ["de_tanf", "de_tanf_monthly_benefit", "de_tanf_annual_benefit"],
    number: { applicable_tanf_standard_of_need: 1_500 },
  },
};
const slugs = Object.keys(STATES);

it("concerns no other program, and no call that states the number", async () => {
  expect(await missingNumber({ program: getProgram("us-ny-tanf")!, facts: { family_size: 3 } })).toBeNull();
  for (const slug of slugs) expect(await missingNumber({ program: getProgram(slug)!, facts: STATES[slug].number }), slug).toBeNull();
});

describe.skipIf(!hasEngine)("on the real engine", () => {
  it.each(slugs)("%s: gives the reason and the State's office for the calculation, whatever is stated of the family", async (program) => {
    for (const facts of [{}, STATES[program].family]) {
      const result = await run("compute", { program, period: "2026-01", facts });
      expect(result).toMatchObject({ kind: MISSING_NUMBER, program, period: "2026-01", output: STATES[program].amount });
      expect(result.error).toMatch(/^Axiom can't calculate cash assistance for \w+ yet: .*poverty level, and Axiom's rules don't have that number\. The State's cash assistance office can say/);
      expect(result.applied.disclosures).toEqual([result.error]);
      expect(result).not.toHaveProperty("outputs");
      expect(JSON.stringify(result)).not.toMatch(/\$|:0[,}]/);
    }
  });

  it.each(slugs)("%s: withholds a lookup only where it hangs on the number, and gives the others unchanged", async (slug) => {
    const { family, hanging } = STATES[slug];
    const program = getProgram(slug)!;
    const withheld: string[] = [];
    for (const { name } of program.outputs) {
      const result = await run("lookup_value", { program: slug, output: name, period: "2026-01", facts: family });
      if (result.kind === MISSING_NUMBER) withheld.push(name);
      else {
        const { outputs } = await computeProgram({ program, period: "2026-01", facts: family, outputsOverride: [name] });
        expect(result, name).toMatchObject({ name, value: outputs.find((o) => o.name === name)?.value });
      }
    }
    expect(withheld.sort()).toEqual([...hanging].sort());
  }, 60_000);

  it.each(slugs)("%s: calculates as before with the number stated", async (program) => {
    const { family, number, amount } = STATES[program];
    const result = await run("compute", { program, period: "2026-01", facts: { ...family, ...number } });
    expect(valueOf(result, amount)).toBeGreaterThan(0);
  });

  it("keeps a \"not eligible\" that holds whatever the number is", async () => {
    for (const [program, facts, amount, failed] of [
      ["us-ct-tanf", { family_assets: 6_001 }, "ct_tfa", "ct_tfa_eligible"],
      ["us-ct-tanf", { family_failed_to_cooperate_with_child_support_enforcement: true }, "ct_tfa", "ct_tfa_eligible"],
      ["us-ct-tanf", { total_gross_earnings: 8_000, ct_tfa_countable_income_at_application: 8_000 }, "ct_tfa", "ct_tfa_eligible"],
      ["us-az-tanf", { ...AZ_PARENT, gross_countable_income: 40_000 }, "az_tanf", "az_tanf_prospectively_eligible"],
      ["us-de-tanf", { household_has_minor_or_pregnant_member: false }, "de_tanf_annual_benefit", null],
      ["us-de-tanf", { gross_income: 20_000, unearned_income: 20_000 }, "de_tanf_annual_benefit", null],
    ] as const) {
      const result = await run("compute", { program, period: "2026-01", facts });
      expect(valueOf(result, amount), JSON.stringify(facts)).toBe(0);
      if (failed) expect(valueOf(result, failed), JSON.stringify(facts)).toBe("not_holds");
    }
  });

  it("keeps the lookups about one rule, and says that Delaware's table is from before October 2026", async () => {
    const looked = (program: string, output: string, facts: Facts) => run("lookup_value", { program, output, period: "2026-10", facts });
    expect(await looked("us-ct-tanf", "exit_interview_required", { family_leaving_assistance_at_thirty_six_month_limit: true })).toMatchObject({ value: "holds" });
    expect(await looked("us-ct-tanf", "asset_eligibility", { family_assets: 6_001 })).toMatchObject({ value: "not_holds" });
    expect(await looked("us-az-tanf", "cost_of_employment_deduction", { participant_is_in_needy_family: true, participant_is_employed: true })).toMatchObject({ value: 90 });
    const table = await looked("us-de-tanf", "de_tanf_payment_standard", { assistance_unit_member_count: 3 });
    expect(table).toMatchObject({ value: 338 });
    expect(table.applied.disclosures.join("\n")).toContain("has the amounts through September 2026");
  });

  it("Arizona: gives no $0 where the rules read an income test that isn't held as failed", async () => {
    for (const flag of ["kinship_foster_care_child_only_case", "tribal_tanf_budgetary_unit_for_which_ca_needy_family_test_is_not_conducted"]) {
      expect(await run("compute", { program: "us-az-tanf", period: "2026-01", facts: { ...AZ_PARENT, [flag]: true } }), flag).toMatchObject({ kind: MISSING_NUMBER });
    }
  });

  it("reports a mistake in the call as before", async () => {
    const result = await run("compute", { program: "us-ct-tanf", facts: { family_asets: 100 } });
    expect(result).toHaveProperty("suggestions");
    expect(result).not.toHaveProperty("kind", MISSING_NUMBER);
  });
});
