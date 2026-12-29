/**
 * Yes-or-no facts about a household that no SNAP rule here reads.
 *
 * The app takes them all the same, so that somebody who states one gets no
 * amount that leaves it out. The assistant sees them among the program's
 * inputs (describe.ts). They never reach the rules engine: the request is
 * built without them (request-builder.ts).
 */
import type { Facts } from "./request-builder";

export interface AddedFact {
  name: string;
  /** What a yes means, for the assistant. */
  means: string;
  /** What stands in place of the amount beside a yes. Without it another place decides (snap-allowance.ts). */
  instead?: string;
  /** The amount can be higher than the rules' result, so their $0 doesn't stand either. */
  can_raise?: true;
  /** What the assistant is told besides. */
  hint?: string;
}

/** California's energy assistance (snap-allowance.ts). */
export const ENERGY_AID = "household_received_energy_assistance_payment_over_20_dollars";

const STRIKE: AddedFact = {
  // 7 U.S.C. 2015(d)(3); 7 CFR 273.1(e): what counts is eligibility the day before the strike, and the higher
  // income. Who isn't a striker is in the same paragraph; the exemptions are those of 273.7(b)(1).
  name: "household_contains_striking_member",
  means:
    "Somebody in the household is on strike this month. Don't send it for a lockout, nor for somebody who isn't on strike but can't work because of one. " +
    "Nor if, the day before the strike, the striker was under 16 or 60 or over, was unfit for work, was responsible for the care of a child under 6 or of somebody who can't care for themselves, " +
    "was at least half time in a recognized school, training program or college, got unemployment benefits, met the work rules for cash assistance, or took part regularly in a drug or alcohol treatment program. " +
    "Having a job isn't such a reason.",
  instead: "With somebody on strike, SNAP can depend on the household's income from before the strike, which this calculation doesn't have. The local SNAP office can work it out.",
};
const WIN: AddedFact = {
  // 7 U.S.C. 2015(s); 7 CFR 273.11(r): a household that is certified when it wins.
  name: "substantial_lottery_or_gambling_winnings_received",
  means:
    "The household was getting SNAP on the day somebody in it received a cash prize from a single game, and SNAP hasn't been approved again since. That day counts, not the day of the game. " +
    "Before taxes, it's at least the resource limit for households with somebody 60 or over or disabled; of a shared bet only the household's part counts. Don't send it for a household that wasn't getting SNAP when the money came.",
  instead: "After a large cash lottery or gambling prize received while getting SNAP, a household can't get SNAP until it meets the income and resource limits again. The local SNAP office can say whether it does.",
};

export const ADDED_FACTS: Readonly<Record<string, readonly AddedFact[]>> = {
  "us-ny-snap": [STRIKE, WIN],
  "us-ca-snap": [
    STRIKE,
    WIN,
    {
      // 7 CFR 273.26 and 273.27
      name: "calworks_ended_within_last_five_months",
      means: "CalWORKs ended within the five months before the month asked about.",
      instead: "After CalWORKs ends, the county may continue the last CalFresh amount for up to five months, adjusted for the cash aid that ended. This calculation doesn't include that. The county can say which amount applies.",
      can_raise: true,
    },
    {
      // 7 CFR 273.11(j), (j)(5), (6) and (8)
      name: "calworks_reduced_as_penalty",
      means: "CalWORKs is cut because somebody didn't do what it requires, such as going to work activities, though they could and had no good reason, or because of fraud. The cash aid case is still open, and that person was getting CalFresh when it happened, whenever the cut began. " +
        "Don't send it for a late or missing paper, for something that the person wasn't able to do, for a time limit or a child who isn't counted, " +
        "nor if that person has since become ineligible for CalWORKs for another reason or their case is closed. It follows the person only on a move to another household within California.",
      instead: "When CalWORKs is cut as a penalty, the cut alone doesn't raise CalFresh. This calculation doesn't have the cash aid from before the cut. The county can say which amount applies.",
    },
    {
      // 7 U.S.C. 2014(e)(6)(C)(iv)(I). A payment for a whole season counts for each of its months.
      name: ENERGY_AID,
      means:
        "In this month or in the 12 months before, LIHEAP, or a similar program that helps low-income households with heating or cooling, paid more than $20 a year to the household or on its behalf. A discount on electricity for light and appliances isn't one. " +
        "State it, true or false, only if the user said so. The app asks for it where the amount depends on it.",
    },
  ],
};

export const addedFacts = (slug: string): readonly AddedFact[] => (Object.hasOwn(ADDED_FACTS, slug) ? ADDED_FACTS[slug] : []);

/** The facts stated in one place, apart: those that go to the rules, and those that don't. */
export function apart(slug: string, facts: Facts = {}): { rules: Facts; added: Facts } {
  const names = new Set(addedFacts(slug).map(({ name }) => name));
  const pick = (own: boolean) => Object.fromEntries(Object.entries(facts).filter(([name]) => names.has(name) === own)) as Facts;
  return { rules: pick(false), added: pick(true) };
}

export const [RENT, RENT_COSTS, RENT_MANAGING] = ["rental_property_gross_income", "rental_property_business_costs", "average_rental_property_management_hours_per_week"];
/** In Colorado rent is earned income if one member manages the property for 20 hours a week or more (10 CCR 2506-1,
 *  4.403 and 4.404(D)). The rules here leave it out of the other income then and don't add it to the earnings. */
const MANAGED_RENT = {
  instead:
    "In Colorado, rent from a property that somebody in the household manages for 20 hours a week or more counts as earnings, after its costs, and this calculation doesn't include that. The county can work out the amount.",
  can_raise: true,
  hint: " Don't ask for a total that includes the rent, and don't offer another way to calculate it.",
} as const;

/** What stands in place of an amount by itself: the added facts to which somebody's or the household's facts say
 *  yes, and that rent. */
export const statedInstead = (slug: string, everyone: readonly Facts[]): Array<Pick<AddedFact, "instead" | "can_raise" | "hint">> => [
  ...addedFacts(slug).filter(({ name, instead }) => instead && everyone.some((own) => own[name] === true)),
  ...(slug === "us-co-snap" && everyone.some((own) => Number(own[RENT]) > 0) && everyone.some((own) => Number(own[RENT_MANAGING]) >= 20) ? [MANAGED_RENT] : []),
];
