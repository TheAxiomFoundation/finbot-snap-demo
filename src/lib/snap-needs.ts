/**
 * Facts of a household that count only together with another one, and where the
 * app asks for that one or puts it in its place.
 *
 * The rules take 0 or no for what nobody stated. Where a stated fact needs a
 * second one, a further calculation with the second one at its other end shows
 * which results turn on it. Those are withheld, and every other one stays. No
 * figure of that calculation is given.
 */
import type { BuildOptions, Facts } from "./request-builder";
import { HEATING, withoutUnaskedNo } from "./snap-allowance";
import { memberFacts, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { readResults, type MemberRefusal } from "./snap-members";

/** A stated fact that needs a second one. */
export interface Need {
  programs: readonly string[];
  /** Whether the first one is stated and the second isn't. */
  open: (everyone: readonly Facts[]) => boolean;
  /** The same call with the second one at its other end. */
  other: (options: BuildOptions) => BuildOptions;
  /** The visitor is asked for it, or no result is given that turns on it. */
  answer: "ask" | "withhold";
  kind?: HouseholdQuestion["kind"];
  /** The question or the sentence, word for word. */
  says: string;
  /** How a call states the second one. */
  hint?: string;
}

const NEEDS: readonly Need[] = [...HEATING];

/** What stands in place of the results that turn on a second fact, and their
 *  names; null where none of these does. A result about one person reads no
 *  household costs. `main` are the program's own results: what decides on them
 *  goes first. */
export async function openNeeds(given: BuildOptions, names: readonly string[], main: readonly string[], chat?: readonly ChatTurn[]): Promise<{ answer: HouseholdQuestion | MemberRefusal; differ: ReadonlySet<string> } | null> {
  const { program } = given;
  // In a chat that hasn't come to energy assistance yet, a "no" on it isn't the visitor's, so the app asks all the same.
  const options = withoutUnaskedNo(given, chat);
  const open = NEEDS.filter((need) => need.programs.includes(program.slug) && need.open(memberFacts(options)));
  const asked = [...new Set([...names, ...main])].filter((name) => program.outputs.some((output) => output.name === name && output.entity !== program.member_entity));
  if (open.length === 0 || asked.length === 0) return null;
  // Each by itself, and all of them: two can cancel each other out.
  const ways = open.length > 1 ? [...open.map((need) => [need]), open] : [open];
  const [now, ...others] = await Promise.all([options, ...ways.map((way) => way.reduce((one, need) => need.other(one), options))].map((one) => readResults(one, asked)));
  // Two calculations without an answer don't agree on one.
  const differ = others.map((one) => asked.filter((name) => !now || !one || now.values[name] !== one.values[name]));
  if (differ.every((one) => one.length === 0)) return null;
  const turning = (on: readonly string[]) => open.filter((_, i) => differ[i].some((name) => on.includes(name)));
  const [first, ...more] = [turning(main), turning(asked), open].find((found) => found.length > 0)!.sort((one, two) => two.answer.localeCompare(one.answer));
  const same = [first, ...more.filter(({ answer }) => answer === first.answer)];
  const text = [...new Set(same.map(({ says }) => says))].join(" ");
  return {
    differ: new Set(differ.flat()),
    answer:
      first.answer === "ask"
        ? {
            error: text,
            kind: same.length === 1 && first.kind ? first.kind : "fact_missing",
            program: program.slug,
            hint: `No amount is given yet. The app puts this question to the user as your reply. Don't answer it yourself: ask and wait. ${same.map(({ hint }) => hint).join(" ")}`,
          }
        : { error: text, kind: "member_cannot_get_snap", program: program.slug, hint: "Reply with the sentences in `error`, word for word. Give no amount, and don't call again without the fact or with another one in its place." },
  };
}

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
