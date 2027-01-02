/**
 * Two checks on Colorado's SNAP results (snap-needs.ts).
 *
 * - Above twice the poverty line a household with somebody 60 or over or
 *   disabled has a limit on savings. The rules here take the home's or a car's
 *   whole value off what is counted, also where a debt had lowered it, and
 *   exempt whatever is called inaccessible. Below that line there's no limit,
 *   and these facts change nothing.
 * - The rules have a second way to a month's net income. It takes child support
 *   off twice and leaves out the deduction for homeless households. The benefit
 *   doesn't rest on it.
 */
import type { BuildOptions } from "./request-builder";
import { withFacts } from "./snap-allowance";
import { memberFacts } from "./snap-household";
import { isAllotment, readResults, Unchecked } from "./snap-members";

const NONE: ReadonlySet<string> = new Set();
/** The facts that say that something is out of reach (10 CCR 2506-1, 4.410(F)), besides what its sale would bring. */
const OUT_OF_REACH = ["resource_cash_value_not_accessible_to_household", "resource_in_probate_or_sale_barred_by_lien", "real_property_good_faith_sale_effort"];
const [HOME, CAR, INACCESSIBLE, OTHER] = ["home_and_surrounding_property_value", "household_vehicle_resource_value", "inaccessible_resource_value", "other_household_resource_value"];
export const DOUBTFUL_RESOURCES = [HOME, CAR, INACCESSIBLE];

/** The results that change if no more is taken off for a home or a car than was counted for it, and what nothing shows to be out of reach counts. */
export async function turnOnResources(options: BuildOptions): Promise<ReadonlySet<string>> {
  const { program } = options;
  const [INCOME, LIMIT, LAND, GOODS] = ["snap_gross_monthly_income", "co_snap_expanded_categorical_gross_income_limit", "snap_real_property_resource_value", "snap_non_liquid_resource_value"];
  const RESULTS = ["snap_eligible", "snap_monthly_allotment"];
  const now = (await readResults(options, [INCOME, LIMIT, LAND, GOODS, ...RESULTS]))?.values;
  const held = new Set(program.outputs.filter(({ name }) => name === "snap_eligible" || isAllotment(program, name)).map(({ name }) => name));
  if (!now || !Number.isFinite(now[INCOME]) || !Number.isFinite(now[LIMIT])) return new Unchecked(held);
  if (Number(now[INCOME]) <= Number(now[LIMIT])) return NONE;
  if (![LAND, GOODS, "snap_monthly_allotment"].every((name) => Number.isFinite(now[name])) ||
      (now.snap_eligible !== "holds" && now.snap_eligible !== "not_holds")) return new Unchecked(held);
  const everyone = memberFacts(options);
  const amount = (name: string) => Math.max(0, ...everyone.map((own) => Number(own[name]) || 0));
  const shown = everyone.some((own) => OUT_OF_REACH.some((name) => own[name] === true));
  const counted = withFacts(options, {
    [HOME]: Math.min(amount(HOME), Number(now[LAND])), [CAR]: Math.min(amount(CAR), Number(now[GOODS])),
    ...(!shown && { [INACCESSIBLE]: 0, [OTHER]: amount(OTHER) + amount(INACCESSIBLE) }),
  });
  const then = (await readResults(counted, RESULTS))?.values;
  if (RESULTS.some((name) => then?.[name] === undefined)) return new Unchecked(held);
  return RESULTS.every((name) => then![name] === now[name]) ? NONE : held;
}

/** The results of the second way to the net income. */
export const SECOND_WAY = ["snap_net_income_pre_shelter", "snap_net_income", "snap_net_income_for_allotment", "snap_household_food_contribution", "snap_allotment_before_minimum", "snap_regular_month_allotment"];

/** All of them, where it comes out a dollar or more apart from what the benefit rests on. Below that it's only the cents. */
export async function turnOnSecondWay(options: BuildOptions): Promise<ReadonlySet<string>> {
  const PAIRS = [["snap_net_income_pre_shelter", "snap_net_income_before_shelter"], ["snap_net_income", "snap_net_monthly_income"]];
  const values = (await readResults(options, PAIRS.flat()))?.values;
  if (!PAIRS.flat().every((name) => Number.isFinite(values?.[name]))) return new Unchecked(SECOND_WAY);
  return PAIRS.every(([one, two]) => Math.abs(Number(values![one]) - Number(values![two])) < 1) ? NONE : new Set(SECOND_WAY);
}
