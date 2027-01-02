/**
 * Facts of a household that count only together with another one, and where the
 * app asks for that one or puts it in its place.
 *
 * The rules take 0 or no for what nobody stated. Where a stated fact needs a
 * second one, a further calculation with the second one at its other end shows
 * which results turn on it. Those are withheld, and every other one stays. No
 * figure of that calculation is given. What no fact can say, such as a State's
 * own rounding, has a check in place of it (snap-rounding.ts, snap-colorado.ts).
 */
import { PAY_TO_MONTH } from "./grounding";
import type { BuildOptions, Facts } from "./request-builder";
import { RENT, RENT_COSTS, RENT_MANAGING } from "./snap-added-facts";
import { HEATING, withFacts, withoutUnaskedNo } from "./snap-allowance";
import { DOUBTFUL_RESOURCES, SECOND_WAY, turnOnResources, turnOnSecondWay } from "./snap-colorado";
import { memberFacts, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { householdSize, isAllotment, isNumber, NOT_CHECKED, readResults, Unchecked, WEEKLY_PAY, type MemberRefusal } from "./snap-members";
import { turnOnLimits } from "./snap-rounding";
import { askFor, personNeeds, WEEKS_PAY, WEEKS_PAY_HINT, weeksPayOpen, withWeeksPay, wordsOf } from "./snap-undetermined";

/** A stated fact that needs a second one. */
export interface Need {
  programs: readonly string[];
  /** Whether the first one is stated and the second isn't. */
  open: (everyone: readonly Facts[], chat: readonly ChatTurn[] | undefined, options: BuildOptions) => boolean;
  /** The same call with the second one at its other end. */
  other?: (options: BuildOptions) => BuildOptions;
  /** In place of that: a check of its own, which gives the results that it changes. */
  turns?: (options: BuildOptions) => Promise<ReadonlySet<string>>;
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
const EXCLUDED = "snap_income_exclusions";
/** A household's earnings for the month. */
const earned = (slug: string) => (slug === CO ? "snap_countable_earned_income" : "snap_gross_monthly_earned_income");
const stated = (everyone: readonly Facts[], name: string) => everyone.some((own) => isNumber(own[name]));
/** What the household earns in a month: what is stated for it, or else the weekly pay of everybody. A month has
 *  the State's number of weeks for a full month (7 CFR 273.10(c)(2)(i)). Pay among the
 *  household's facts is what each of them earns (prompts.ts). */
const weekly = (everyone: readonly Facts[]) => everyone.flatMap((own) => WEEKLY_PAY.map((name) => Number(own[name]) || 0)).reduce((one, two) => one + two, 0);
const most = (everyone: readonly Facts[], name: string) => Math.max(0, ...everyone.map((own) => Number(own[name]) || 0));
const withEarnings = (slug: string, more = 0) => (options: BuildOptions) => {
  const everyone = memberFacts(options);
  const month = stated(everyone, earned(slug)) ? most(everyone, earned(slug)) : weekly(everyone) * Number(PAY_TO_MONTH[slug][0]);
  return withFacts(options, { [earned(slug)]: Math.round((month + more) * 100) / 100 });
};
export { PAY_TO_MONTH };
export const FULL_PAY = "Turn pay by the week, or every two weeks, into a month's, unless the user says that the job starts or ends in that month: then send the pay that they expect in it.";
export const PUPIL_PAY = "If an excluded pupil turns 18 this month, leave out the pupil's pay through this month. Count it starting next month.";
const SEND_EARNINGS = (slug: string) =>
  `After the user's next message call again with the month's earnings in \`${earned(slug)}\`, for the household. ${FULL_PAY} Pay that they give by the week counts times ${PAY_TO_MONTH[slug][0]}, and pay every two weeks times ${PAY_TO_MONTH[slug][1]}. The pay of a pupil under 18 who lives with a parent doesn't count: it's 0 if nobody else earns anything. ${PUPIL_PAY} ` +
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
  besides: SECOND_WAY,
};

/** Pay that doesn't count brings no earnings deduction either (7 CFR 273.9(d)(2), MPP 63-503.311(a) and (b)). The rules
 *  here take income that doesn't count off the total only, so a call has to leave such pay out of the earnings. */
export const EXCLUDED_PAY = "Is any of the income that SNAP doesn't count pay from work, such as the pay of a pupil who lives with a parent? If so, how much of it a month?";
const excludedPay: Need = {
  programs: [CA, NY],
  open: (everyone) => most(everyone, EXCLUDED) > 0 && most(everyone, earned(CA)) > 0,
  other: (options) => {
    const [pay, off] = [earned(CA), EXCLUDED].map((name) => most(memberFacts(options), name));
    return withFacts(options, { [earned(CA)]: Math.max(0, pay - off), [EXCLUDED]: Math.max(0, off - pay) });
  },
  answer: "ask",
  says: EXCLUDED_PAY,
  hint: `${PUPIL_PAY} After the user's next message call again without \`${EXCLUDED}\`: leave pay that doesn't count out of \`${earned(CA)}\`, and other income that doesn't count out of \`snap_total_monthly_unearned_income\`. Child support that the household pays isn't such income: send it as \`snap_allowable_monthly_child_support_payments\`, and leave the pay whole.`,
};

/** An income that only the cents or New York's own rounding put on one side of a limit (snap-rounding.ts). */
const atTheLimit = (state: string, office: string, program: string) =>
  `Your household's income is within a few dollars of one of ${state}'s income limits, and I can't work that out exactly yet. Your ${office} can tell you whether you get ${program}, and how much.`;
export const AT_THE_LIMIT_CA = atTheLimit("California", "county", "CalFresh");
export const AT_THE_LIMIT_NY = atTheLimit("New York", "local SNAP office", "SNAP");
const limits = (slug: string, says: string): Need => ({
  programs: [slug],
  open: (everyone) => [earned(slug), "snap_total_monthly_unearned_income"].some((name) => most(everyone, name) > 0),
  turns: turnOnLimits,
  answer: "withhold",
  says,
});

/** A household without an income limit that has three or more people can come to $0. New York's offices deny it or close its
 *  case (7 CFR 273.10(e)(2)(iii)(A)), and the rules here call it eligible. The amount stands. */
export const ZERO_NEW_YORK = "I can't say whether a household of three or more people counts as eligible for SNAP in New York when the amount is $0. Your local SNAP office can tell you.";
const zeroNewYork: Need = {
  programs: [NY],
  open: (everyone) => [earned(NY), "snap_total_monthly_unearned_income"].some((name) => most(everyone, name) > 0),
  turns: async (options) => {
    if ((householdSize(options) ?? 1) < 3) return new Set<string>();
    const month = (await readResults(options, ["snap_eligible", "snap_monthly_allotment"]))?.values;
    if (month?.snap_eligible === "not_holds") return new Set<string>();
    if (month?.snap_eligible !== "holds" || !Number.isFinite(month.snap_monthly_allotment)) {
      return new Unchecked(options.program.outputs.filter(({ name }) => name === "snap_eligible" || isAllotment(options.program, name)).map(({ name }) => name));
    }
    return new Set(month.snap_monthly_allotment === 0 ? ["snap_eligible"] : []);
  },
  answer: "withhold",
  says: ZERO_NEW_YORK,
};

/** Colorado's limit on savings above twice the poverty line, and its second net income (snap-colorado.ts). */
export const SAVINGS_COLORADO = "With your income Colorado has a limit on what you own, and I can't work out yet what counts for it. So I can't give you an amount. Your county can.";
export const SECOND_WAY_COLORADO = "I can't give this figure for a household that pays child support or is homeless. The amount of SNAP doesn't rest on it. Your county SNAP office can check the figure.";
const resources: Need = {
  programs: [CO],
  open: (everyone) => everyone.some((own) => own.snap_member_is_elderly_or_disabled === true) && DOUBTFUL_RESOURCES.some((name) => most(everyone, name) > 0),
  turns: turnOnResources,
  answer: "withhold",
  says: SAVINGS_COLORADO,
};
const secondWay: Need = {
  programs: [CO],
  open: (everyone) => ["average_monthly_child_support_paid", "estimated_monthly_child_support_paid"].some((name) => most(everyone, name) > 0) || everyone.some((own) => own.all_household_members_experiencing_homelessness === true),
  turns: turnOnSecondWay,
  answer: "withhold",
  says: SECOND_WAY_COLORADO,
};

/** The rules here read medical costs in whole dollars. The State rounds as well, later on, so only these two are another figure than the household's. */
export const MEDICAL_CENTS = "I take medical costs in whole dollars, so I can't give this figure to the cent. Your county SNAP office can check it.";
const medicalCents: Need = {
  programs: [CO],
  open: (everyone) => !Number.isInteger(most(everyone, MEDICAL)),
  turns: async () => new Set(["snap_total_medical_expenses", "medical_excess"]),
  answer: "withhold",
  says: MEDICAL_CENTS,
};

const NEEDS: readonly Need[] = [
  ...HEATING, ...[CA, CO, NY].map(weeklyPay), rentHours, gaveUpWork, standardMedical, excludedPay, limits(CA, AT_THE_LIMIT_CA), limits(NY, AT_THE_LIMIT_NY), zeroNewYork, resources, secondWay, medicalCents,
];

/** What stands in place of the results that turn on a second fact, and their
 *  names; null where none of these does. A rule about one person is compared for
 *  somebody who lives alone. `main` are the program's own results: what decides on them
 *  goes first. `ready` are the questions that only a ready answer settles (snap-questions.ts). */
export async function openNeeds(given: BuildOptions, names: readonly string[], main: readonly string[], chat?: readonly ChatTurn[], ready: readonly Need[] = []): Promise<{ answer: HouseholdQuestion | MemberRefusal; figure: string; differ: ReadonlySet<string> } | null> {
  const { program } = given;
  // In a chat that hasn't come to energy assistance yet, a "no" on it isn't the visitor's, so the app asks all the same.
  const options = withoutUnaskedNo(given, chat);
  const open = [...ready, ...NEEDS.filter((need) => need.programs.includes(program.slug) && need.open(memberFacts(options), chat, options)), ...personNeeds(options)];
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
    if (!runs.has(key)) runs.set(key, readAll(some.reduce((one, need) => need.other?.(one) ?? one, options)));
    return runs.get(key)!;
  };
  // What each one changes by itself, and beside all the others: one can matter only once another is known.
  const byItself = new Map<Need, (name: string) => boolean>();
  // And what it's known to change, the benefit included, with which others are held: a comparison that failed shows no reason.
  const shown = new Map<Need, (name: string) => boolean>();
  const differ = await Promise.all(open.map(async (need) => {
    if (need.turns) {
      const found = await need.turns(options);
      shown.set(need, () => !(found instanceof Unchecked));
      return results.filter((name) => found.has(name));
    }
    const [now, alone, all, without, between] = await Promise.all([...[[], [need], open, open.filter((one) => one !== need)].map(run), need.between ? readAll(need.between(options)) : run([])]);
    // Two calculations without an answer don't agree on one.
    const pairs = [[now, alone], [all, without], [now, between]];
    const turns = (name: string) => pairs.some(([one, two]) => !one || !two || one[name] == null || one[name] !== two[name]);
    shown.set(need, (name) => pairs.some(([one, two]) => one?.[name] != null && two?.[name] != null && one[name] !== two[name]));
    byItself.set(need, (name) => [[now, alone], [all, without]].every(([one, two]) => !one || !two || one[name] == null || one[name] !== two[name]));
    // No allotment is given while it's open who gets SNAP, also if both calculations agree on it.
    const held = (name: string) => need.besides?.includes(name) || isAllotment(program, name);
    return results.filter((name) => !need.keeps?.includes(name) && (turns(name) || (held(name) && main.some((one) => results.includes(one) && turns(one)))));
  }));
  const turning = (on: readonly string[]) => open.filter((_, i) => differ[i].some((name) => on.includes(name)));
  const requested = given.outputsOverride ?? main;
  const on = turning(requested).length > 0 ? requested : results;
  // What no answer can settle goes first, unless it can stop to matter with an answer that the visitor hasn't given. A check on the
  // calculation as it stands (`turns`) waits for the answers that change it.
  const rank = (need: Need) => (need.answer === "ask" ? 1 : on.some((name) => results.includes(name) && byItself.get(need)?.(name)) ? 0 : 2);
  const [first, ...more] = turning(on).sort((one, two) => rank(one) - rank(two));
  if (!first) return null;
  const same = (first.answer === "ask" ? [first] : [first, ...more.filter((need) => need.answer === first.answer)])
    .map((need): Need => (need.answer === "ask" || [...on, ...main].some(shown.get(need)!) ? need : { ...need, says: NOT_CHECKED, figure: NOT_CHECKED }));
  return {
    differ: new Set(differ.flat()),
    figure: [...new Set(same.map(({ says, figure }) => figure ?? says))].join(" "),
    answer:
      first.answer === "ask"
        ? askFor(program.slug, same)
        : { error: wordsOf(same), kind: "member_cannot_get_snap", program: program.slug, hint: "Reply with the sentences in `error`, word for word. Give no amount, and don't call again without the fact or with another one in its place." },
  };
}
