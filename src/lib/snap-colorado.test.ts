import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import type { Facts } from "./request-builder";
import { PLACE_TO_STAY } from "./copy";
import type { ChatTurn } from "./snap-household";
import { createTools } from "./tools";

const CO = "us-co-snap";
const SAVINGS = "With your income Colorado has a limit on what you own, and I can't work out yet what counts for it. So I can't give you an amount. Your county can.";
const SECOND_WAY = "I can't give this figure for a household that pays child support or is homeless. The amount of SNAP doesn't rest on it. Your county SNAP office can check the figure.";
const SAID: ChatTurn[] = [{ role: "user", text: "How much SNAP in Colorado? I'll tell you about my savings, and I'm older than 60." }];

describe.skipIf(!engineAvailable())("Colorado's savings and its second net income, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; value?: unknown; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
  const context = { toolCallId: "snap-colorado-test", messages: [] };
  const old = { member_age: 70, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true };
  const adult = { member_age: 40, member_is_us_citizen: true };
  const call = (facts: Facts, ...people: Facts[]) => ({ program: CO, period: SNAP_TEST_PERIOD, facts: { ...answers(CO).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })) });
  /** The chat, and a homeless household's answer on what it pays for a place to stay. */
  const chat = (args: ReturnType<typeof call>): ChatTurn[] => [...SAID, ...((args.facts as Facts).all_household_members_experiencing_homelessness ? [{ role: "assistant" as const, text: PLACE_TO_STAY.question, calls: [{ args, result: { error: PLACE_TO_STAY.question } }] }, { role: "user" as const, text: (args.facts as Facts).homeless_household_has_shelter_costs ? PLACE_TO_STAY.yes : PLACE_TO_STAY.no }] : [])];
  const compute = async (args: ReturnType<typeof call> & { extra_outputs?: string[] }) => (await createTools(undefined, chat(args)).compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>) => (await createTools(undefined, chat(args)).lookup_value.execute!({ ...args, output }, context)) as Result;
  const valueOf = (name: string, { outputs }: Result) => outputs?.find((one) => one.name === name)?.value;

  /** An income above twice the poverty line that high medical costs bring under the limit on net income. */
  const HIGH = { other_gain_or_benefit_payments: 2800, total_medical_expenses: 1700 };
  const CASH = { liquid_resource_current_redemption_rate: 10000 };
  const HOME = { home_and_surrounding_property_owned_or_purchased: true, household_occupies_home: true, home_and_surrounding_property_value: 300000, real_property_county_assessor_actual_value: 300000 };
  const DEBT = { real_property_amount_owed: 200000 };

  it("above twice the poverty line gives nothing that turns on what the home, a car or money out of reach takes off", async () => {
    for (const facts of [{ ...CASH, ...HOME, ...DEBT }, { ...CASH, household_vehicle_resource_value: 12000 }, { inaccessible_resource_value: 10000 }] as Facts[]) {
      const args = call({ ...HIGH, ...facts }, old);
      expect(await compute(args), JSON.stringify(facts)).toMatchObject({ kind: "member_cannot_get_snap", error: SAVINGS });
      for (const name of ["snap_eligible", "snap_benefit", "snap_regular_month_allotment"]) expect(await lookup(name, args), name).toMatchObject({ error: SAVINGS });
    }
  }, 60_000);

  it("starts the savings comparison above the inclusive $2,610 limit", async () => {
    const homeowner = (income: number) => call({ ...HIGH, ...CASH, ...HOME, ...DEBT, other_gain_or_benefit_payments: income }, old);
    // $2,610 less $209 and $1,665 leaves $736. The contribution is $221.
    expect(valueOf("snap_benefit", await compute(homeowner(2610)))).toBe(77);
    expect((await compute(homeowner(2611))).error).toBe(SAVINGS);
  }, 60_000);

  it("gives the amount where they change nothing", async () => {
    // By hand: $2,800 less $209 and $1,665 is $926, or with $1,000 of income the whole $0.
    for (const [facts, amount] of [
      [{ ...HIGH, ...HOME, ...DEBT }, 24], [{ ...HIGH, ...HOME }, 24], [{ ...HIGH, household_vehicle_resource_value: 12000 }, 24], [{ ...HIGH, inaccessible_resource_value: 4000 }, 24],
      [{ ...HIGH, inaccessible_resource_value: 10000, resource_cash_value_not_accessible_to_household: true }, 24],
      [{ other_gain_or_benefit_payments: 1000, ...CASH, ...HOME, ...DEBT }, 60],
    ] as Array<[Facts, number]>) expect(valueOf("snap_benefit", await compute(call(facts, old))), JSON.stringify(facts)).toBe(amount);
  }, 60_000);

  it("leaves out the figures of the second way, and keeps the amount", async () => {
    const NAMES = ["snap_net_income", "snap_regular_month_allotment", "snap_net_monthly_income"];
    // By hand: $1,500 less $300, $300 and $209 is $691; $785 less $208. And $900 less $209 and $199 is $492; $298 less $148.
    for (const [args, benefit, net] of [
      [call({ snap_countable_earned_income: 1500, average_monthly_child_support_paid: 300, child_support_payment_verified: true, child_support_payment_history_months: 3 }, adult, adult, adult), 577, 691],
      [call({ other_gain_or_benefit_payments: 900, all_household_members_experiencing_homelessness: true, homeless_household_has_shelter_costs: true }, adult), 150, 492],
    ] as const) {
      const result = await compute({ ...args, extra_outputs: NAMES });
      expect([valueOf("snap_benefit", result), valueOf("snap_net_monthly_income", result)]).toEqual([benefit, net]);
      expect(result.extra_outputs_errors).toEqual(NAMES.slice(0, 2).map((name) => expect.objectContaining({ name, error: SECOND_WAY })));
      expect((await lookup("snap_net_income", args)).error).toBe(SECOND_WAY);
    }
    // Where both ways agree, they stay.
    expect((await lookup("snap_net_income", call({ other_gain_or_benefit_payments: 900, all_household_members_experiencing_homelessness: true }, adult))).value).toBe(691);
  }, 60_000);
});
