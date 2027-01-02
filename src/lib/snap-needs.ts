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
import { RENT, RENT_COSTS, RENT_MANAGING } from "./snap-added-facts";
import { HEATING, withFacts, withoutUnaskedNo } from "./snap-allowance";
import { memberFacts, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { isNumber, readResults, WEEKLY_PAY, type MemberRefusal } from "./snap-members";
import { askFor, personNeeds, WEEKS_PAY, WEEKS_PAY_HINT, weeksPayOpen, withWeeksPay, wordsOf } from "./snap-undetermined";

/** A stated fact that needs a second one. */
export interface Need {
  programs: readonly string[];
  /** Whether the first one is stated and the second isn't. */
  open: (everyone: readonly Facts[], chat: readonly ChatTurn[] | undefined, options: BuildOptions) => boolean;
  /** The same call with the second one at its other end. */
  other: (options: BuildOptions) => BuildOptions;
  /** And with it in between, where the result can differ there alone. */
  between?: (options: BuildOptions) => BuildOptions;
  /** The visitor is asked for it, or no result is given that turns on it. */
  answer: "ask" | "withhold";
  kind?: HouseholdQuestion["kind"];
  /** The question or the sentence, word for word. */
  says: string;
  /** The same where only a figure behind the benefit turns on it, and the benefit is given. */
  figure?: string;
  /** Results that go with the benefit: withheld where it is, also if both calculations agree on them. */
  besides?: readonly string[];
  /** Results that are given all the same: they're the household's own figures, and the other calculation only puts others in their place. */
  keeps?: readonly string[];
  /** How a call states the second one. */
  hint?: string;
}

export const MONTHS_EARNINGS = "How much does your household earn in a month in all: from jobs before taxes and payroll deductions, and from a business after its costs (0 if it makes a loss, but say so if it's a farm that takes in $1,000 or more a year)? If it varies, an average month is enough. If a job begins or ends in that month, give what you expect for it.";
export const RENT_HOURS = "How many hours a week do you spend managing the rented-out property? If several of you do it, give the hours of whoever does the most. If it varies, an average week is enough.";
/** Colorado's standard deduction for medical costs, which its benefit doesn't read here: 10 CCR 2506-1, 4.407.61. */
const MEDICAL_COSTS = "For verified medical costs of this size, of somebody who is 60 or over or disabled, Colorado has a standard medical deduction. I can't count it in the benefit yet, so ";
export const STANDARD_MEDICAL = `${MEDICAL_COSTS}I can't give you an amount. Your county SNAP office can.`;
export const FIGURE_STANDARD_MEDICAL = `${MEDICAL_COSTS}I leave out the figures that change with it. The amount of SNAP is the same either way.`;
const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const MEDICAL = "total_medical_expenses";
/** A household's earnings for the month. */
const earned = (slug: string) => (slug === CO ? "snap_countable_earned_income" : "snap_gross_monthly_earned_income");
const stated = (everyone: readonly Facts[], name: string) => everyone.some((own) => isNumber(own[name]));
/** What the household earns in a month: what is stated for it, or else the weekly pay of everybody. A month has
 *  4.3 weeks or the State's own number (7 CFR 273.10(c)(2)(i)); 13 / 3 is the largest of them. A pay among the
 *  household's facts is what each of them earns (prompts.ts). */
const weekly = (everyone: readonly Facts[]) => everyone.flatMap((own) => WEEKLY_PAY.map((name) => Number(own[name]) || 0)).reduce((one, two) => one + two, 0);
const most = (everyone: readonly Facts[], name: string) => Math.max(0, ...everyone.map((own) => Number(own[name]) || 0));
const withEarnings = (slug: string, more = 0) => (options: BuildOptions) => {
  const everyone = memberFacts(options);
  const month = stated(everyone, earned(slug)) ? most(everyone, earned(slug)) : (weekly(everyone) * 13) / 3;
  return withFacts(options, { [earned(slug)]: Math.round((month + more) * 100) / 100 });
};
const SEND_EARNINGS = (slug: string) =>
  `After the user's next message call again with the month's earnings in \`${earned(slug)}\`, for the household. The pay of a pupil under 18 who lives with a parent doesn't count: it's 0 if nobody else earns anything. ` +
  // Farm losses offset other income at $1,000 in annual receipts (7 CFR 273.11(a)(2)(ii), 10 CCR 2506-1, 4.403.12(E)).
  "What a business earns is 0 if it makes a loss, except for a farm that takes in $1,000 or more a year. Then say that this calculation doesn't have that and that the local SNAP office can work it out.";

/** Somebody's weekly pay counts for the work rules only: the income test and
 *  the deductions read the household's earnings for the month. A stated 0 stands,
 *  as for a pupil under 18 (7 CFR 273.9(c)(7)). */
const weeklyPay = (slug: string): Need => ({
  programs: [slug],
  open: (everyone) => weekly(everyone) > 0 && !stated(everyone, earned(slug)),
  other: withEarnings(slug),
  // Earnings of any size bring New York's higher income limit (18 NYCRR 387.14(a)(5)), and more of them can pass it.
  ...(slug === NY && { between: (options: BuildOptions) => withFacts(options, { [earned(slug)]: 1 }) }),
  answer: "ask",
  says: MONTHS_EARNINGS,
  hint: SEND_EARNINGS(slug),
});

/** Rent that somebody earns by managing the property stops the calculation (snap-added-facts.ts), and without the hours
 *  nobody has said whether it does. With earnings somebody who lives alone can meet the rules about work too. */
const rentHours: Need = {
  programs: [CO],
  open: (everyone) => most(everyone, RENT) > 0 && !stated(everyone, RENT_MANAGING),
  other: (options) => {
    const [rent, costs] = [RENT, RENT_COSTS].map((name) => most(memberFacts(options), name));
    return withFacts(withEarnings(CO, Math.max(0, rent - costs))(options), { [RENT_MANAGING]: 20 });
  },
  between: (options) => (memberFacts(options).length === 1 ? withWeeksPay(options) : options),
  answer: "ask",
  says: RENT_HOURS,
  hint: `After the user's next message call again with the hours in \`${RENT_MANAGING}\`, 0 if somebody outside the household does it. They are one person's average, never those of two people together.`,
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

/** Above $35 a month Colorado deducts $165 at least. The rules here deduct what goes beyond $35, and that's as much from
 *  $200 on. They read whole dollars: $199.99 is $200 in both calculations. $35.01 is $35 in the first one, where the
 *  State's deduction counts already.
 *  A household with nobody 60 or over or disabled has no such deduction, and its results are the same. */
const standardMedical: Need = {
  programs: [CO],
  open: (everyone) => most(everyone, MEDICAL) > 35 && most(everyone, MEDICAL) < 200,
  other: (options) => withFacts(options, { [MEDICAL]: 200 }),
  answer: "withhold",
  says: STANDARD_MEDICAL,
  figure: FIGURE_STANDARD_MEDICAL,
  // These read the State's deduction, and the benefit beside them doesn't.
  keeps: ["snap_total_medical_expenses", "medical_excess"],
  besides: ["snap_net_income_pre_shelter", "snap_net_income", "snap_net_income_for_allotment", "snap_household_food_contribution", "snap_allotment_before_minimum", "snap_regular_month_allotment"],
};

const NEEDS: readonly Need[] = [...HEATING, ...[CA, CO, NY].map(weeklyPay), rentHours, gaveUpWork, standardMedical];

/** What stands in place of the results that turn on a second fact, and their
 *  names; null where none of these does. A rule about one person is compared for
 *  somebody who lives alone. `main` are the program's own results: what decides on them
 *  goes first. */
export async function openNeeds(given: BuildOptions, names: readonly string[], main: readonly string[], chat?: readonly ChatTurn[], energy?: Need): Promise<{ answer: HouseholdQuestion | MemberRefusal; figure: string; differ: ReadonlySet<string> } | null> {
  const { program } = given;
  // In a chat that hasn't come to energy assistance yet, a "no" on it isn't the visitor's, so the app asks all the same.
  const options = withoutUnaskedNo(given, chat);
  const open = [...(energy ? [energy] : []), ...NEEDS.filter((need) => need.programs.includes(program.slug) && need.open(memberFacts(options), chat, options)), ...personNeeds(options)];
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
  const byItself = new Map<Need, (name: string) => boolean>();
  const differ = await Promise.all(open.map(async (need) => {
    const [now, alone, all, without, between] = await Promise.all([...[[], [need], open, open.filter((one) => one !== need)].map(run), need.between ? readAll(need.between(options)) : run([])]);
    // Two calculations without an answer don't agree on one.
    const turns = (name: string) => [[now, alone], [all, without], [now, between]].some(([one, two]) => !one || !two || one[name] !== two[name]);
    byItself.set(need, (name) => !now || !alone || now[name] !== alone[name]);
    return results.filter((name) => !need.keeps?.includes(name) && (turns(name) || (need.besides?.includes(name) && main.some((one) => results.includes(one) && turns(one)))));
  }));
  const turning = (on: readonly string[]) => open.filter((_, i) => differ[i].some((name) => on.includes(name)));
  const requested = given.outputsOverride ?? main;
  const on = turning(requested).length > 0 ? requested : results;
  // What no answer can settle goes first, unless it matters only under an answer that the visitor hasn't given.
  const rank = (need: Need) => (need.answer === "ask" ? 1 : on.some((name) => results.includes(name) && byItself.get(need)!(name)) ? 0 : 2);
  const [first, ...more] = turning(on).sort((one, two) => rank(one) - rank(two));
  if (!first) return null;
  const same = first.kind === "energy_aid_missing" ? [first] : [first, ...more.filter(({ answer, kind }) => answer === first.answer && kind !== "energy_aid_missing")];
  return {
    differ: new Set(differ.flat()),
    figure: [...new Set(same.map(({ says, figure }) => figure ?? says))].join(" "),
    answer:
      first.answer === "ask"
        ? askFor(program.slug, same)
        : { error: wordsOf(same), kind: "member_cannot_get_snap", program: program.slug, hint: "Reply with the sentences in `error`, word for word. Give no amount, and don't call again without the fact or with another one in its place." },
  };
}
