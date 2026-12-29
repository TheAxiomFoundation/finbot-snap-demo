/**
 * Facts of a household that count only together with another one, and where the
 * app asks for that one or puts it in its place.
 */
import type { BuildOptions } from "./request-builder";
import { memberFacts } from "./snap-household";
import type { MemberRefusal } from "./snap-members";

const EARNED = "snap_countable_earned_income";
const [RENT, COSTS, MANAGING] = ["rental_property_gross_income", "rental_property_business_costs", "average_rental_property_management_hours_per_week"];

export const RENT_IS_EARNED =
  "In Colorado, rent counts as earnings if your household manages the property 20 hours a week or more. Axiom hasn't calculated SNAP with it yet. Your county can tell you the amount.";

/** The rent after costs that a Colorado household earns by managing the
 *  property 20 hours a week or more (10 CCR 2506-1, 4.403 and 4.404(D)), or 0.
 *  The rules leave it out of the other income then, and the earnings are an
 *  input of their own. */
export function earnedRent({ program, facts, members }: Pick<BuildOptions, "program" | "facts" | "members">): number {
  if (program.slug !== "us-co-snap") return 0;
  const [rent, costs, hours] = [RENT, COSTS, MANAGING].map((name) => most({ facts, members }, name));
  return hours >= 20 ? Math.max(0, rent - costs) : 0;
}

const most = (stated: Pick<BuildOptions, "facts" | "members">, name: string) => Math.max(0, ...memberFacts(stated).map((own) => Number(own[name]) || 0));

/** What stands in place of SNAP until a call has that rent among the earnings,
 *  or null. `earlier` is the rent of an earlier call of the same answer. */
export function rentOutside(options: Pick<BuildOptions, "program" | "facts" | "members">, earlier: number): MemberRefusal | null {
  const rent = earnedRent(options);
  if (rent === 0 && most(options, EARNED) >= earlier) return null;
  return {
    error: RENT_IS_EARNED,
    kind: "member_cannot_get_snap",
    program: options.program.slug,
    until_corrected: true,
    hint:
      `Nothing was calculated. The rent after costs is $${rent || earlier} a month, and it's earned income. Send it in \`${EARNED}\` together with the household's other earnings, once if it's already in there. ` +
      `Leave \`${RENT}\` and \`${COSTS}\` out, keep \`${MANAGING}\`, and call again at once. Don't ask the user.`,
  };
}
