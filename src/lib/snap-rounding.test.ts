import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import type { Facts } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { readResults } from "./snap-members";
import { netWithCents, turnOnLimits } from "./snap-rounding";
import { createTools } from "./tools";

const [CA, NY] = ["us-ca-snap", "us-ny-snap"];
const [PAY, OTHER, RENT, EXCLUDED] = ["snap_gross_monthly_earned_income", "snap_total_monthly_unearned_income", "household_shelter_costs_incurred", "snap_income_exclusions"];
const OWN_HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const LIMIT = "Your household's income is within a few dollars of one of New York's income limits, and I can't work that out exactly yet. Your local SNAP office can tell you whether you get SNAP, and how much.";
const LIMIT_CA = "Your household's income is within a few dollars of one of California's income limits, and I can't work that out exactly yet. Your county can tell you whether you get CalFresh, and how much.";
const ZERO = "I can't say whether a household of three or more people counts as eligible for SNAP in New York when the amount is $0. Your local SNAP office can tell you.";
const EXCLUDED_PAY = "Is any of the income that SNAP doesn't count pay from work, such as the pay of a pupil who lives with a parent? If so, how much of it a month?";
const SAID: ChatTurn[] = [{ role: "user", text: "How much SNAP? I have no savings and nobody is disabled." }];

describe("the net income with its cents", () => {
  const step = (more: Record<string, number>) => ({
    snap_total_gross_income: 0, snap_standard_deduction: 209, snap_excess_medical_deduction_for_net_income: 0, snap_homeless_shelter_deduction_for_net_income: 0, snap_total_allowable_shelter_expenses: 0, snap_excess_shelter_deduction_for_net_income: 0, snap_excess_shelter_cost: more.snap_excess_shelter_deduction_for_net_income ?? 0, ...more,
  });

  it("is what the two States' steps give by hand", () => {
    // $816 less $209 is $607; $900 less half of it is $596.50; $10.50 is left.
    const rent = step({ snap_total_gross_income: 816, snap_total_allowable_shelter_expenses: 900, snap_excess_shelter_deduction_for_net_income: 597 });
    expect([NY, CA].map((slug) => netWithCents(slug, [{ [OTHER]: 816, [RENT]: 900 }], rent))).toEqual([10.5, 11]);
    // $829 of wages less $165.80, $731 and $209; $1,062 less half of $1,185.20 is $469.40.
    const older = step({ snap_total_gross_income: 1560, snap_total_allowable_shelter_expenses: 1062, snap_excess_shelter_deduction_for_net_income: 469 });
    expect([NY, CA].map((slug) => netWithCents(slug, [{ [PAY]: 829, [OTHER]: 731 }], older))).toEqual([715.8, 716]);
    // At the cap the shelter deduction stays: $1,950 less $389.60, $223 and $744.
    const capped = step({ snap_total_gross_income: 1950, snap_standard_deduction: 223, snap_total_allowable_shelter_expenses: 1870, snap_excess_shelter_deduction_for_net_income: 744, snap_excess_shelter_cost: 1202 });
    expect([NY, CA].map((slug) => netWithCents(slug, [{ [PAY]: 1948, [OTHER]: 2, [RENT]: 1870 }], capped))).toEqual([593.4, 593]);
  });

  it("counts the excess over $35 for an entitled household even when the engine rounded it away", () => {
    const before = step({ snap_total_gross_income: 3001, snap_total_allowable_shelter_expenses: 2882, snap_excess_shelter_deduction_for_net_income: 1486 });
    const costs = { [OTHER]: 3001, [RENT]: 2882.4, snap_total_medical_expenses: 35.4 };
    expect(netWithCents(NY, [{ ...costs, snap_member_is_elderly_or_disabled: true }], before)).toBe(1305);
    expect(netWithCents(NY, [costs], before)).toBe(1305.6);
  });

  it("takes the cents that were stated", () => {
    // $1,000.40 less $200.08, $209, $50.25 of care and $65.50 over $35 of medical costs is $475.57; $300.75 less half of it is $62.965.
    const costs = step({ snap_total_gross_income: 1000, snap_excess_medical_deduction_for_net_income: 66, snap_total_allowable_shelter_expenses: 301, snap_excess_shelter_deduction_for_net_income: 63 });
    const facts = { [PAY]: 1000.4, [RENT]: 300.75, snap_allowable_monthly_dependent_care_expenses: 50.25, snap_total_medical_expenses: 100.5 };
    expect(netWithCents(NY, [facts], costs)).toBe(412.605);
    expect(netWithCents(CA, [facts], costs)).toBe(413);
    // Cents can come to more than a dollar, and that's no cap: $1,500 less $209, $65.49, $50.49 and $20.49 is $1,154.53; $900.49 less half of it is $323.225.
    const many = step({ snap_total_gross_income: 1500, snap_excess_medical_deduction_for_net_income: 65, snap_total_allowable_shelter_expenses: 900, snap_excess_shelter_deduction_for_net_income: 322 });
    const all = { [OTHER]: 1500, [RENT]: 900.49, snap_allowable_monthly_dependent_care_expenses: 50.49, snap_allowable_monthly_child_support_payments: 20.49, snap_total_medical_expenses: 100.49 };
    expect(netWithCents(NY, [all], many)).toBe(831.305);
    // Just below the cap of $744 with its cents, where the rules' whole dollars come to $745: $1,066 less $209 and $65.50 is $791.50; $1,139.50 less half of it is $743.75.
    const near = step({ snap_total_gross_income: 1066, snap_excess_medical_deduction_for_net_income: 66, snap_total_allowable_shelter_expenses: 1140, snap_excess_shelter_deduction_for_net_income: 744, snap_excess_shelter_cost: 745 });
    expect(netWithCents(NY, [{ [OTHER]: 1066, [RENT]: 1139.5, snap_total_medical_expenses: 100.5 }], near)).toBe(47.75);
    // Without the medical deduction its cents don't count, and nothing goes below zero.
    expect(netWithCents(NY, [{ [OTHER]: 209.5, snap_total_medical_expenses: 20.4 }], step({ snap_total_gross_income: 210 }))).toBe(0.5);
    // Income that doesn't count has cents as well: $400 less $0.40 and $209. Beside the homeless deduction there's no other for shelter: $1,000 less $209 and $199.
    expect(netWithCents(NY, [{ [OTHER]: 500, [EXCLUDED]: 100.4 }], step({ snap_total_gross_income: 400 }))).toBe(190.6);
    expect(netWithCents(CA, [{ [OTHER]: 1000 }], step({ snap_total_gross_income: 1000, snap_homeless_shelter_deduction_for_net_income: 199, snap_total_allowable_shelter_expenses: 500 }))).toBe(592);
    expect(netWithCents(NY, [{ [OTHER]: 100.5 }], step({ snap_total_gross_income: 101 }))).toBe(0);
  });
});

describe.skipIf(!engineAvailable())("results that turn on a limit, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; hint?: string; value?: unknown; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
  const context = { toolCallId: "snap-rounding-test", messages: [] };
  const call = (program: string, facts: Facts, size = 1, own: Facts = {}) => ({
    program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: size, ...facts }, members: Array.from({ length: size }, () => ({ facts: { member_age: 40, member_is_us_citizen: true, ...own } })),
  });
  const compute = async (args: ReturnType<typeof call> & { extra_outputs?: string[] }, tools = createTools(undefined, SAID)) => (await tools.compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>, tools = createTools(undefined, SAID)) => (await tools.lookup_value.execute!({ ...args, output }, context)) as Result;
  const valueOf = (name: string, { outputs }: Result) => outputs?.find((one) => one.name === name)?.value;
  const old = { member_age: 70, snap_member_is_elderly_or_disabled: true };

  it("keeps what the engine gives for final cents in California and New York (January 1 decision)", async () => {
    // Compatibility only. Section 273.10(e)(2)(ii)(A) gives $294 at $10.50 or $11 net,
    // $117 at $600.40 in NY, and $478 (NY) or $477 (CA) at $226.50 before rounding.
    for (const slug of [CA, NY]) {
      const tools = createTools(undefined, SAID);
      for (const [facts, size, amount] of [[{ [OTHER]: 816, [RENT]: 900 }, 1, 295], [{ [OTHER]: 809.4 }, 1, 118], [{ [PAY]: 1200, [RENT]: 900, ...(slug === NY && { household_has_earned_income_budgeted_for_snap: true }) }, 2, 478]] as Array<[Facts, number, number]>) {
        expect(valueOf("snap_benefit", await compute(call(slug, facts, size), tools)), `${slug} ${JSON.stringify(facts)}`).toBe(amount);
      }
    }
  }, 60_000);

  const turned = async (slug: string, facts: Facts, size = 1) => [...(await turnOnLimits({ program: getProgram(slug)!, period: SNAP_TEST_PERIOD, facts: { household_size: size, ...facts } }))];

  it("holds the verdict where the limit on net income lies between the two", async () => {
    // Somebody of 70 with an income above the limits that lift that test: $3,001 and $2,883 of costs leave $2,792, $1,487 and $1,305.
    const aged = { snap_member_is_elderly_or_disabled: true };
    const net = async (facts: Facts) => (await readResults({ program: getProgram(CA)!, period: SNAP_TEST_PERIOD, facts: { household_size: 1, ...aged, ...facts } }, ["snap_net_monthly_income", "snap_standard_net_income_eligible", "snap_eligible"]))!.values;
    const edge = { [OTHER]: 3000.5, [RENT]: 2882 };
    expect(await net(edge)).toEqual({ snap_net_monthly_income: 1306, snap_standard_net_income_eligible: "not_holds", snap_eligible: "not_holds" });
    expect(await turned(CA, { ...aged, ...edge })).toEqual(expect.arrayContaining(["snap_eligible", "snap_benefit"]));
    expect(await turned(CA, { ...aged, [OTHER]: 3003, [RENT]: 2882 })).toEqual([]);
    // By hand: $1,893 less a fifth of it and $209 is $1,305.40, which California rounds to $1,305. Somebody who has no such test gets the amount.
    expect(await net({ snap_member_is_elderly_or_disabled: false, [PAY]: 1893 })).toEqual({ snap_net_monthly_income: 1306, snap_standard_net_income_eligible: "not_holds", snap_eligible: "holds" });
    expect(await turned(CA, { [PAY]: 1893 })).toEqual([]);
  }, 60_000);

  it.each([CA, NY])("%s keeps a waived benefit on both sides of the ordinary net test", async (slug) => {
    // The engine meets $1,305 in the first case and misses by $1 in the second.
    // Keeping cents gives $1,305.72 and $1,304.918, respectively.
    for (const [facts, passes] of [[{ [PAY]: 1000.4, [OTHER]: 714.4 }, "holds"], [{ [PAY]: 1000.51, [OTHER]: 713.51 }, "not_holds"]] as const) {
      const waiver = slug === NY ? "snap_income_limit_exemption_for_categorically_eligible_household" : "calfresh_mce_net_income_eligibility_test_waived";
      const options = { ...call(slug, facts), program: getProgram(slug)! };
      expect((await readResults(options, [waiver, "snap_standard_net_income_eligible"]))?.values).toEqual({ [waiver]: "holds", snap_standard_net_income_eligible: passes });
      expect(await turned(slug, facts)).toEqual([]);
      expect(valueOf("snap_benefit", await compute(call(slug, facts)))).toBe(24);
    }
  }, 60_000);

  it("New York holds a non-waived medical crossing", async () => {
    expect(await turned(NY, { ...old, [OTHER]: 3001, [RENT]: 2882.4, snap_total_medical_expenses: 35.4 })).toContain("snap_benefit");
  }, 60_000);

  it("California: holds the verdict where stated cents go over a limit that whole dollars meet", async () => {
    const { value } = await lookup("calfresh_mce_gross_income_limit", call(CA, {}));
    const limit = Number(value);
    expect(limit).toBeGreaterThan(2000);
    expect(await lookup("snap_eligible", call(CA, { [OTHER]: limit + 0.4 }))).toMatchObject({ error: LIMIT_CA });
    // The same for pay, and for what doesn't count.
    expect((await turned(CA, { [PAY]: limit + 0.4 })).includes("snap_eligible")).toBe(true);
    expect((await turned(CA, { [OTHER]: limit + 100, snap_income_exclusions: 99.6 })).includes("snap_eligible")).toBe(true);
    // Without the brochure that lifts it, a household has the limit at 130 percent.
    const lower = Number((await lookup("snap_gross_income_limit_130_percent_fpl_48_states_dc", call(CA, {}))).value);
    for (const [facts, holds] of [[{ household_was_issued_pub_275: false, household_has_online_access_to_pub_275: false }, true], [{}, false]] as Array<[Facts, boolean]>) {
      expect((await turned(CA, { [OTHER]: lower + 0.4, [RENT]: 1500, ...facts })).includes("snap_eligible"), JSON.stringify(facts)).toBe(holds);
    }
    for (const [income, verdict] of [[limit, "holds"], [limit - 0.4, "holds"], [limit + 1, "not_holds"]] as const) expect((await lookup("snap_eligible", call(CA, { [OTHER]: income }))).value, String(income)).toBe(verdict);
  }, 60_000);

  it("New York: neither a verdict nor an amount between its limit and the rules' own", async () => {
    // With wages alone, $3,332 must cross back under $3,331.50 in the probe.
    expect(await compute(call(NY, { [PAY]: 3332 }, 3))).toMatchObject({ error: LIMIT });
    expect(await turned(NY, { [PAY]: 3331 }, 3)).toEqual([]);
    // Four people, 130 percent: $3,483 in USDA's table. The rules go up to $3,484.
    const four = (income: number, more: Facts = {}) => call(NY, { [OTHER]: income, [RENT]: 2500, [OWN_HEATING]: true, household_resides_in_new_york_city: true, ...more }, 4);
    expect(await compute(four(3484))).toMatchObject({ kind: "member_cannot_get_snap", error: LIMIT });
    expect(await lookup("snap_eligible", four(3484))).toMatchObject({ error: LIMIT });
    for (const income of [3482, 3483]) expect(valueOf("snap_eligible", await compute(four(income))), String(income)).toBe("holds");
    expect(valueOf("snap_eligible", await compute(four(3485)))).toBe("not_holds");
    // 150 percent with earnings: $4,019 and $4,020.
    const earner = (income: number) => four(income - 100, { [PAY]: 100, household_has_earned_income_budgeted_for_snap: true });
    expect(await lookup("snap_eligible", earner(4020))).toMatchObject({ error: LIMIT });
    expect((await lookup("snap_eligible", earner(4019))).value).toBe("holds");
    // Two people, where the rules' limit is ten cents below USDA's: with a high rent eligible by the ordinary test either way, and without it only by this limit.
    const two = (rent: number) => turned(NY, { [OTHER]: 2292, [RENT]: rent }, 2);
    expect(await two(2500)).toEqual([]);
    expect(await two(0)).toContain("snap_eligible");
  }, 60_000);

  it("New York holds disputed rows by name, alone and beside either kind of verdict", async () => {
    const rows = [130, 150].map((percent) => `ny_snap_categorical_gross_income_limit_${percent}_percent_fpl`);
    const agrees = "ny_snap_categorical_gross_income_limit_200_percent_fpl";
    // For three people a year's and a month's rounding come to one figure, for four they don't.
    expect((await lookup(agrees, call(NY, {}, 3))).value).toBe(4442);
    for (const output of rows) {
      const result = await lookup(output, call(NY, {}, 4));
      expect(result.error).toContain("local SNAP office");
      expect(result.value).toBeUndefined();
    }
    for (const income of [500, 3484]) {
      const result = await compute({ ...call(NY, { [OTHER]: income }, 4), extra_outputs: [...rows, "snap_standard_deduction"] });
      expect(result.extra_outputs_errors?.map(({ name }) => name)).toEqual(rows);
      const shown = result.outputs ?? (result as { other_results?: Array<{ name: string }> }).other_results;
      expect(shown?.map(({ name }) => name)).toContain("snap_standard_deduction");
      for (const name of rows) expect(shown?.map((one) => one.name)).not.toContain(name);
    }
  }, 60_000);

  it("New York: a $0 for three or more people without the verdict", async () => {
    // By hand: three people with $2,880 are within 130 percent. Less $209 it's $2,671, and 30% of that is $802, more than their most of $785.
    const pension = (size: number, income: number) => call(NY, { [OTHER]: income, household_resides_in_new_york_city: true }, size);
    const three = await compute(pension(3, 2880));
    expect([valueOf("snap_benefit", three), valueOf("snap_eligible", three)]).toEqual([0, undefined]);
    expect(three.extra_outputs_errors).toEqual([expect.objectContaining({ name: "snap_eligible", error: ZERO })]);
    expect((await lookup("snap_eligible", pension(3, 2880))).error).toBe(ZERO);
    expect((await lookup("snap_benefit", pension(3, 2880))).value).toBe(0);
    for (const [size, income] of [[2, 2200], [3, 2000]]) expect(valueOf("snap_eligible", await compute(pension(size, income))), String(size)).toBe("holds");
    expect(valueOf("snap_eligible", await compute(pension(3, 9000)))).toBe("not_holds");
  }, 60_000);

  it.each([CA, NY])("%s: asks whether income that doesn't count is pay", async (slug) => {
    const pay = (facts: Facts) => call(slug, { ...(slug === NY && { household_has_earned_income_budgeted_for_snap: true }), ...facts }, 2);
    const tools = createTools(undefined, SAID);
    const asked = await compute(pay({ [PAY]: 1500, [EXCLUDED]: 500 }), tools);
    expect(asked).toMatchObject({ kind: "fact_missing", error: EXCLUDED_PAY });
    expect(asked.hint).toContain(`without \`${EXCLUDED}\``);
    expect(asked.hint).toContain("Child support that the household pays isn't such income: send it as `snap_allowable_monthly_child_support_payments`, and leave the pay whole.");
    expect(await compute(pay({ [PAY]: 1000 }), tools)).toMatchObject({ error: EXCLUDED_PAY });
    // By hand: $1,000 less $200 and $209 is $591; $546 less $178.
    const later = createTools(undefined, [...SAID, { role: "assistant", text: EXCLUDED_PAY }, { role: "user", text: "Yes, $500." }]);
    expect(valueOf("snap_benefit", await compute(pay({ [PAY]: 1000 }), later))).toBe(368);
    // Not without earnings, and not where it changes nothing.
    expect(valueOf("snap_benefit", await compute(call(slug, { [OTHER]: 1500, [EXCLUDED]: 500 }, 2)))).toBe(308);
    expect(valueOf("snap_benefit", await compute(pay({ [PAY]: 400, [EXCLUDED]: 300 })))).toBe(546);
  }, 60_000);
});
