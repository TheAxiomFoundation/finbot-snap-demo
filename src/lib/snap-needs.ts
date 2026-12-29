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
import { HEATING, withFacts, withoutUnaskedNo } from "./snap-allowance";
import { memberFacts, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { isNumber, readResults, WEEKLY_PAY, type MemberRefusal } from "./snap-members";
import { askFor, personNeeds, WEEKS_PAY, WEEKS_PAY_HINT, weeksPayOpen, withWeeksPay, wordsOf } from "./snap-undetermined";

/** A stated fact that needs a second one. */
export interface Need {
  programs: readonly string[];
  /** Whether the first one is stated and the second isn't. `asked`: whether the app has put a question in this chat. */
  open: (everyone: readonly Facts[], asked: (question: string) => boolean) => boolean;
  /** The same call with the second one at its other end. */
  other: (options: BuildOptions) => BuildOptions;
  /** And with it in between, where the result can differ there alone. */
  between?: (options: BuildOptions) => BuildOptions;
  /** The visitor is asked for it, or no result is given that turns on it. */
  answer: "ask" | "withhold";
  kind?: HouseholdQuestion["kind"];
  /** The question or the sentence, word for word. */
  says: string;
  /** How a call states the second one. */
  hint?: string;
}

export const MONTHS_EARNINGS = "How much does your household earn in a month in all: from jobs before taxes and payroll deductions, and from a business after its costs (0 if it makes a loss)? An average month is enough.";
export const MONTHS_EARNINGS_AND_RENT =
  "How much does your household earn in a month in all: from jobs before taxes and payroll deductions, from a business after its costs (0 if it makes a loss), and, if one of you manages a rented-out property 20 hours a week or more on average, from the rent after its costs? An average month is enough.";
const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
/** A household's earnings for the month. */
const earned = (slug: string) => (slug === CO ? "snap_countable_earned_income" : "snap_gross_monthly_earned_income");
const stated = (everyone: readonly Facts[], name: string) => everyone.some((own) => isNumber(own[name]));
/** What everybody earns in a week. A pay among the household's facts is one person's. */
const weekly = ({ facts, members }: Pick<BuildOptions, "facts" | "members">) =>
  [facts, ...(members ?? []).map((member) => member.facts)].flatMap((own) => WEEKLY_PAY.map((name) => Number(own?.[name]) || 0)).reduce((one, two) => one + two, 0);

const RENTAL = ["rental_property_gross_income", "rental_property_business_costs", "average_rental_property_management_hours_per_week"];
/** What a Colorado household earns by managing a property, or 0. From 20 hours
 *  a week of one member on, rent after costs is earned income (10 CCR 2506-1,
 *  4.403 and 4.404(D)): the rules leave it out of the other income then, and
 *  the month's earnings are an input of their own. */
const managedRent = (everyone: readonly Facts[]) => {
  const [rent, costs, hours] = RENTAL.map((name) => Math.max(0, ...everyone.map((own) => Number(own[name]) || 0)));
  return hours >= 20 ? Math.max(0, rent - costs) : 0;
};

/** The same household with the earnings that its facts name: those stated for
 *  the month, or else the weekly pay, and that rent. A month has 4.3 weeks or
 *  the State's own number (7 CFR 273.10(c)(2)(i)); 13 / 3 is the largest of them. */
const withEarnings = (slug: string) => (options: BuildOptions) => {
  const everyone = memberFacts(options);
  const month = stated(everyone, earned(slug)) ? Math.max(0, ...everyone.map((own) => Number(own[earned(slug)]) || 0)) : (weekly(options) * 13) / 3;
  return withFacts(options, { [earned(slug)]: Math.round((month + managedRent(everyone)) * 100) / 100 });
};
const SEND_EARNINGS = (slug: string) =>
  `After the user's next message call again with the month's earnings in \`${earned(slug)}\`, for the household. The pay of a pupil under 18 who lives with a parent doesn't count: it's 0 if nobody else earns anything. ` +
  "No loss of a business comes off wages (7 CFR 273.11(a)(2)(ii)). If the user speaks of a farm that makes a loss, say that this calculation doesn't have that and that the local SNAP office can work it out.";

/** Somebody's weekly pay counts for the work rules only: the income test and
 *  the deductions read the household's earnings for the month. A stated 0 stands,
 *  as for a pupil under 18 (7 CFR 273.9(c)(7)). */
const weeklyPay = (slug: string): Need => ({
  programs: [slug],
  open: (everyone) => everyone.some((own) => WEEKLY_PAY.some((name) => Number(own[name]) > 0)) && !stated(everyone, earned(slug)) && !(slug === CO && managedRent(everyone) > 0),
  other: withEarnings(slug),
  // Earnings of any size bring New York's higher income limit (18 NYCRR 387.14(a)(5)), and more of them can pass it.
  ...(slug === NY && { between: (options: BuildOptions) => withFacts(options, { [earned(slug)]: 1 }) }),
  answer: "ask",
  says: MONTHS_EARNINGS,
  hint: SEND_EARNINGS(slug),
});

/** Whether stated earnings hold that rent already, only the visitor can say, so the app asks once in a chat. */
const rentIsEarned: Need = {
  programs: [CO],
  open: (everyone, asked) => managedRent(everyone) > 0 && (!stated(everyone, earned(CO)) || !asked(MONTHS_EARNINGS_AND_RENT)),
  other: withEarnings(CO),
  answer: "ask",
  says: MONTHS_EARNINGS_AND_RENT,
  hint:
    `${SEND_EARNINGS(CO)} Leave ${RENTAL.map((name) => `\`${name}\``).join(", ")} in the call as they are: from 20 hours on the rent counts nowhere else. ` +
    "The hours are one person's average, never those of two people together.",
};

/** Somebody who gave up a job is out, unless exempt from the work rules (7 CFR
 *  273.7(j)(4)): with $217.50 a week, for example (7 CFR 273.7(b)(1)(vii)). A
 *  month's earnings can mean them. For two or more the app gives no amount as
 *  long as one of them fails a rule (snap-members.ts). */
const gaveUpWork: Need = {
  programs: [CA, CO, NY],
  open: weeksPayOpen,
  other: withWeeksPay,
  answer: "ask",
  says: WEEKS_PAY,
  hint: WEEKS_PAY_HINT,
};

const NEEDS: readonly Need[] = [...HEATING, ...[CA, CO, NY].map(weeklyPay), rentIsEarned, gaveUpWork];

/** What stands in place of the results that turn on a second fact, and their
 *  names; null where none of these does. A rule about one person is compared for
 *  somebody who lives alone. `main` are the program's own results: what decides on them
 *  goes first. */
export async function openNeeds(given: BuildOptions, names: readonly string[], main: readonly string[], chat?: readonly ChatTurn[]): Promise<{ answer: HouseholdQuestion | MemberRefusal; differ: ReadonlySet<string> } | null> {
  const { program } = given;
  // In a chat that hasn't come to energy assistance yet, a "no" on it isn't the visitor's, so the app asks all the same.
  const options = withoutUnaskedNo(given, chat);
  const asked = (question: string) => !chat || chat.some((turn) => turn.role === "assistant" && turn.text.includes(question));
  const open = [...NEEDS.filter((need) => need.programs.includes(program.slug) && need.open(memberFacts(options), asked)), ...personNeeds(options)];
  const personal = (name: string) => program.outputs.find((output) => output.name === name)?.entity === program.member_entity;
  const results = [...new Set([...names, ...main])].filter((name) => program.outputs.some((output) => output.name === name) && (!personal(name) || memberFacts(options).length === 1));
  if (open.length === 0 || results.length === 0) return null;
  // One run reads results of the household or of the person.
  const kinds = [results.filter((name) => !personal(name)), results.filter(personal)].filter((some) => some.length > 0);
  const readAll = async (one: BuildOptions) => {
    const found = await Promise.all(kinds.map((some) => readResults(one, some)));
    return found.every((some) => some !== null) ? Object.assign({}, ...found.map((some) => some!.values)) as Record<string, unknown> : null;
  };
  const runs = new Map<string, ReturnType<typeof readAll>>();
  const run = (some: readonly Need[]) => {
    const key = some.map((need) => open.indexOf(need)).join();
    if (!runs.has(key)) runs.set(key, readAll(some.reduce((one, need) => need.other(one), options)));
    return runs.get(key)!;
  };
  // What each one changes by itself, and beside all the others: one can matter only once another is known.
  const differ = await Promise.all(open.map(async (need) => {
    const [now, alone, all, without, between] = await Promise.all([...[[], [need], open, open.filter((one) => one !== need)].map(run), need.between ? readAll(need.between(options)) : run([])]);
    // Two calculations without an answer don't agree on one.
    return results.filter((name) => [[now, alone], [all, without], [now, between]].some(([one, two]) => !one || !two || one[name] !== two[name]));
  }));
  const turning = (on: readonly string[]) => open.filter((_, i) => differ[i].some((name) => on.includes(name)));
  const [first, ...more] = (turning(main).length > 0 ? turning(main) : turning(results)).sort((one, two) => two.answer.localeCompare(one.answer));
  if (!first) return null;
  const same = [first, ...more.filter(({ answer }) => answer === first.answer)];
  return {
    differ: new Set(differ.flat()),
    answer:
      first.answer === "ask"
        ? askFor(program.slug, same)
        : { error: wordsOf(same), kind: "member_cannot_get_snap", program: program.slug, hint: "Reply with the sentences in `error`, word for word. Give no amount, and don't call again without the fact or with another one in its place." },
  };
}
